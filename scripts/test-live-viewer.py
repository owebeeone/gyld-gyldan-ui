"""Verify Gryth editing and filing against a disposable Glade and Native Shared mount."""

from argparse import ArgumentParser
from contextlib import chdir
import json
import os
from pathlib import Path
from secrets import token_urlsafe
from subprocess import PIPE, run
import sys
from tempfile import TemporaryDirectory
from uuid import uuid4


HERE = Path(__file__).resolve().parent
UI = HERE.parent
DEFAULT_CLIENT = UI.parent / "gyld-gyldan-db"


VITE = """
import { createServer } from 'vite';
const server = await createServer({
  configLoader: 'native',
  cacheDir: process.argv[1],
  server: { host: '127.0.0.1' },
});
await server.listen();
console.log('test viewer ' + server.httpServer.address().port);
"""


def verify_filing(objects, expected, observed, requirements_document):
    from gyldan import folders, instance_id

    filing = observed["filing"]
    source_id, destination_id = filing["sourceId"], filing["destinationId"]
    source, destination = objects.get(source_id), objects.get(destination_id)
    assert isinstance(source, objects.get_class("Folder")) and source.name == expected["source"]
    assert isinstance(destination, objects.get_class("Folder")) and destination.name == expected["destination"]
    assert not folders.entries(source)
    assert {instance_id(entry) for entry in folders.entries(destination)} == {
        observed["taskId"], observed["documentId"], instance_id(requirements_document),
    }
    graph = filing["graph"]
    child_id, parent_id = graph["childId"], graph["parentId"]
    child, parent = objects.get(child_id), objects.get(parent_id)
    assert isinstance(child, objects.get_class("Folder")) and child.name == expected["child"]
    assert isinstance(parent, objects.get_class("Folder")) and folders.contains(parent, child)
    removed_id = graph["removedId"]
    assert removed_id not in child.entries
    assert not folders.entries(child)
    return {
        filing["createSource"]: {"folder": source_id},
        filing["createDestination"]: {"folder": destination_id},
        filing["drop"]: {"folder": source_id, "entry": observed["documentId"]},
        filing["move"]: {"folder": destination_id, "entry": observed["documentId"]},
        filing["file"]: {"folder": destination_id, "entry": observed["taskId"]},
        graph["createChild"]: {"folder": child_id},
        graph["moveChild"]: {"folder": parent_id, "entry": child_id},
        graph["createRemovable"]: {"folder": removed_id},
        graph["remove"]: {"folder": removed_id, "removed": True},
        graph["fileRequirements"]: {"folder": destination_id, "entry": instance_id(requirements_document)},
    }


def verify_requirements_document(objects, document, expected):
    from gyldan import instance_id

    assert type(document) is objects.get_class("RequirementsDocument")
    assert (document.title, document.description) == (expected["title"], expected["description"])
    members = list(document.requirements)
    assert [
        {name: getattr(member, name) for name in ("statement", "acceptance_criteria", "priority", "status")}
        for member in members
    ] == expected["rows"]
    assert all(instance_id(member.source) == instance_id(document) for member in members)
    assert all(instance_id(member.project) == instance_id(document.project) for member in members)


def verify_catalog(catalog, role, expected, observed):
    from gyldan import ObjectHandle, instance_id, query

    with catalog.open(name="live-viewer", read_only=True) as database:
        main = database.get_handle("main")
        main_layer = main.get_version().layers[0]
        children = {
            handle.get_version().layers[0].handle_uuid: handle
            for handle in main.iterator() if handle.get_parent_ids() == (main_layer.handle_uuid,)
        }
        assert children.keys() == set(observed["handleIds"].values())
        overlay = children[observed["handleIds"]["overlay"]]
        cow = children[observed["handleIds"]["cow"]]
        # Task and document writes advanced Main after the two children were created.
        assert overlay.get_version().layers[1].change_number == main_layer.change_number
        assert cow.get_version().layers[1].change_number < main_layer.change_number
        objects = ObjectHandle(main)
        handles = query(objects.get_class("Handle"))
        task, = list(query(objects.get_class("WorkItem")))
        documents = {instance_id(document): document for document in query(objects.get_class("Document"))}
        requirements = expected["requirementsDocument"]
        created_requirements = observed["requirements"]
        assert documents.keys() == {observed["documentId"], requirements["id"], created_requirements["id"]}
        document = documents[observed["documentId"]]
        requirements_document = documents[created_requirements["id"]]
        verify_requirements_document(objects, requirements_document, expected["newRequirementsDocument"])
        verify_requirements_document(objects, documents[requirements["id"]], requirements)
        unrelated = query(objects.get_class("Requirement"))
        assert unrelated.where(unrelated.statement == expected["requirementTitle"]).first().source is None
        assert instance_id(unrelated.where(unrelated.statement == requirements["sourceOnly"]).first().source) == requirements["id"]
        assignment, = list(query(objects.get_class("Assignment")))
        stored_receipts = list(query(objects.get_class("PublicationReceipt")))
        receipts = {
            receipt.request_id: json.loads(receipt.records_json)
            for receipt in stored_receipts
        }

        assert instance_id(task) == observed["taskId"]
        assert type(document) is objects.get_class("Document")
        assert instance_id(document) == observed["documentId"]
        assert (task.title, task.objective) == (expected["editedTaskTitle"], expected["editedInstructions"])
        assert (document.title, document.body) == (expected["editedDocumentTitle"], expected["editedBody"])
        assert document.description is None
        assert instance_id(assignment.task) == instance_id(task)
        assert instance_id(assignment.role) == role
        folder_receipts = verify_filing(objects, expected["filing"], observed, requirements_document)
        assert len(stored_receipts) == 7 + len(folder_receipts)
        for spec in expected["handles"]:
            handle_id = observed["handleIds"][spec["mode"]]
            saved_handle = handles.where(handles.runtime_uuid == handle_id).first()
            assert saved_handle.name == spec["label"]
            receipt = receipts.pop(observed["handleRequests"][spec["mode"]])
            assert receipt["handle"] == handle_id
        assert receipts == {
            observed["taskRequestId"]: {"task": observed["taskId"], "assignment": instance_id(assignment)},
            observed["documentRequestId"]: {"document": observed["documentId"]},
            created_requirements["requestId"]: {"document": created_requirements["id"]},
            observed["taskUpdateId"]: {"task": observed["taskId"], "assignment": instance_id(assignment)},
            observed["documentUpdateId"]: {"document": observed["documentId"]},
            **folder_receipts,
        }

        scoped = ObjectHandle(overlay)
        nested = observed["nested"]
        assert nested["parentId"] == overlay.get_id()
        saved_nested = next(handle for handle in main.iterator() if handle.get_id() == nested["id"])
        assert saved_nested.get_parent_ids() == (nested["parentId"],)
        scoped_handles = query(scoped.get_class("Handle"))
        registered_nested = scoped_handles.where(scoped_handles.runtime_uuid == nested["id"]).first()
        assert registered_nested.name == expected["nestedHandle"]["label"]
        scoped_receipts = query(scoped.get_class("PublicationReceipt"))
        overlay_receipts = {
            receipt.request_id: json.loads(receipt.records_json)
            for receipt in scoped_receipts.where(scoped_receipts.destination_handle == observed["handleIds"]["overlay"])
        }
        assert overlay_receipts.pop(nested["requestId"]) == {
            "handle": nested["id"],
            "handle_entry": instance_id(registered_nested),
            "handle_mode": expected["nestedHandle"]["mode"],
        }

        branch = observed["branch"]
        expected_branch = expected["branch"]
        scoped_task = scoped.get(branch["taskId"])
        inherited_task = scoped.get(observed["taskId"])
        scoped_document = scoped.get(branch["documentId"])
        assert (scoped_task.title, scoped_task.objective) == (expected_branch["taskTitle"], expected_branch["instructions"])
        assert (inherited_task.title, inherited_task.objective) == (
            expected["editedTaskTitle"], expected_branch["divergentInstructions"],
        )
        assert (scoped_document.title, scoped_document.body) == (expected_branch["documentTitle"], expected_branch["body"])
        scoped_assignments = query(scoped.get_class("Assignment"))
        scoped_assignment, = list(scoped_assignments.where(scoped_assignments.task == scoped_task))
        assert instance_id(scoped_assignment.role) == role
        assert overlay_receipts == {
            branch["taskRequestId"]: {"task": branch["taskId"], "assignment": instance_id(scoped_assignment)},
            branch["taskOverrideRequestId"]: {"task": observed["taskId"], "assignment": instance_id(assignment)},
            branch["documentRequestId"]: {"document": branch["documentId"]},
        }

        frozen = ObjectHandle(cow)
        frozen_documents = {instance_id(document): document for document in query(frozen.get_class("Document"))}
        assert frozen_documents.keys() == {branch["cowDocumentId"], requirements["id"]}
        frozen_document = frozen_documents[branch["cowDocumentId"]]
        assert instance_id(frozen_document) == branch["cowDocumentId"]
        assert (frozen_document.title, frozen_document.body) == (expected_branch["cowTitle"], expected_branch["cowBody"])
        frozen_receipts = query(frozen.get_class("PublicationReceipt"))
        frozen_receipt, = list(frozen_receipts.where(frozen_receipts.destination_handle == observed["handleIds"]["cow"]))
        assert frozen_receipt.request_id == branch["cowRequestId"]
        assert json.loads(frozen_receipt.records_json) == {"document": branch["cowDocumentId"]}


def browser_check(port, scratch, chrome, settings):
    browser = run(
        ["node", HERE / "test-live-viewer.mjs", chrome,
         f"http://127.0.0.1:{port}", scratch / "chrome"],
        input=json.dumps(settings), text=True, stdout=PIPE, timeout=150, check=True,
    )
    return json.loads(browser.stdout)


def smoke(client, node, supplier, chrome, scratch, screenshot, local_access):
    glade_api = client / "glade-api"
    sys.path[:0] = [str(client), str(glade_api)]
    from examples.run_project import seed
    from gyldan import folders, instance_id, query
    from gyldan_shared import Catalog
    from test_exchange import CHANNEL, assert_transient_node_storage, private_key, start

    catalog_path = scratch / "catalog"
    catalog = Catalog(catalog_path)
    project_title = "Assembly project"
    folder_title = "Qualification work"
    session_title = "Plan the verification"
    requirement_title = "Verify the shared view"
    requirements = {
        "title": "Assembly requirements",
        "description": "Review the requirements for this assembly before inspection.",
        "sourceOnly": "Old draft linked to the source alone",
        "rows": [
            {
                "statement": "Record the alignment of each bracket",
                "acceptance_criteria": "Each bracket has a recorded alignment reading.",
                "priority": "normal",
                "status": "pending",
            },
            {
                "statement": "Check the latch before the assembly is moved",
                "acceptance_criteria": "The latch stays closed during the movement check.",
                "priority": "high",
                "status": "current",
            },
        ],
    }
    with catalog.create("live-viewer") as database:
        objects, project, lens, actors = seed(database, {
            "project": {"title": project_title, "purpose": "Check the mounted live view."},
            "roles": [{"key": "builder", "concept": "Executor", "title": "Builder"}],
            "agents": [{"key": "builder", "role": "builder", "title": "Test builder"}],
        })
        with objects.transaction():
            owner = objects.get(project)
            folder = objects.create("Folder", name=folder_title)
            session = objects.create("Session", name=session_title, project=owner, lens=objects.get(lens))
            folders.add(folder, session)
            requirement = objects.create("Requirement", statement=requirement_title, project=owner)
            objects.create("Verification", requirement=requirement, result="verified")
            requirements_document = objects.create(
                "RequirementsDocument", project=owner, title=requirements["title"], description=requirements["description"],
            )
            requirements["id"] = instance_id(requirements_document)
            requirements_document.requirements = [
                objects.create("Requirement", project=owner, source=requirements_document, **row)
                for row in requirements["rows"]
            ]
            objects.create("Requirement", project=owner, source=requirements_document, statement=requirements["sourceOnly"])
        concept_count = len(list(query(objects.get_class("concept"))))
        assert 50 < concept_count <= 200
    role = actors["builder"]["role_id"]
    key = private_key(scratch / "viewer.key")
    provider_key = private_key(scratch / "provider.key")
    token = token_urlsafe(32)
    marker = f"gyld-browser-stream-{uuid4()}"
    expected = {
        "projectTitle": project_title,
        "folderTitle": folder_title,
        "sessionTitle": session_title,
        "requirementTitle": requirement_title,
        "requirementsDocument": requirements,
        "newRequirementsDocument": {
            "title": "Assembly sign-off requirements",
            "description": "These requirements apply to the assembly sign-off.",
            "rows": [
                {
                    "statement": "Verify every torque reading was recorded",
                    "acceptance_criteria": "Each measured bolt has a torque reading.",
                    "priority": "Must have",
                    "status": "draft",
                },
                {
                    "statement": "Confirm the inspection photos are attached",
                    "acceptance_criteria": "Each inspection has a dated photo.",
                    "priority": "Should have",
                    "status": "draft",
                },
            ],
        },
        "conceptCount": concept_count,
        "handles": [
            {"label": "Wing alignment review", "mode": "overlay", "modeLabel": "Overlay"},
            {"label": "Assembly rehearsal snapshot", "mode": "cow", "modeLabel": "Copy-on-write (COW)"},
        ],
        "nestedHandle": {
            "label": "Frozen wing alignment checkpoint",
            "mode": "cow",
            "modeLabel": "Copy-on-write (COW)",
        },
        "taskTitle": "Inspect live assembly",
        "instructions": "Confirm each part is installed.",
        "documentTitle": "Live assembly notes",
        "body": f"# Live assembly\nRecord created in Gryth.\n{marker}",
        "description": "Initial description",
        "editedTaskTitle": "Inspect live assembly and alignment",
        "editedInstructions": "Confirm each part is installed and aligned.",
        "editedDocumentTitle": "Revised live assembly notes",
        "editedBody": f"# Live assembly\nRecord edited in Gryth.\n{marker}",
        "filing": {
            "source": "Incoming assembly work",
            "destination": "Filed assembly work",
            "child": "Nested assembly records",
            "removable": "Temporary assembly notes",
        },
        "branch": {
            "taskTitle": "Check alignment in the overlay",
            "instructions": "Record the branch result before publishing it.",
            "divergentInstructions": "Confirm each part is installed and check the overlay exceptions.",
            "documentTitle": "Overlay alignment notes",
            "body": f"# Wing alignment review\nNotes kept in the overlay.\n{marker}",
            "cowTitle": "COW rehearsal notes",
            "cowBody": f"# Assembly rehearsal snapshot\nNotes kept in the snapshot branch.\n{marker}",
        },
    }

    node_env = {**os.environ, "HOME": str(scratch / "home"), "GLADE_HOME": str(scratch / "glade")}
    with start(
        [node, "--profile", "local", "--name", "gyld-viewer-test",
         "--app", glade_api / "gyldan-api.glade",
         "--local-channel", CHANNEL, "--local-channel-provider-key-file", provider_key,
         "0", scratch / "store"],
        ready="listening ", env=node_env,
    ) as port:
        address = f"ws://127.0.0.1:{port}"
        worker_env = [
            argument for name in ("PYTHONPATH", "GYLDAN_VALIDATOR_NATIVE", "PYTHONDONTWRITEBYTECODE")
            if name in os.environ for argument in ("--worker-env", name)
        ]
        supplier_command = [
            supplier, "serve", "--node", address, "--key-file", key,
            "--provider-key-file", provider_key, *worker_env,
            "--", sys.executable, client / "glade_api.py", "--catalog", catalog_path,
            "--database", "live-viewer", "--project", project, "--actor", "viewer-test",
            "--allow-role", role,
        ]
        gateway_env = {name: value for name, value in os.environ.items() if not name.startswith("GYLD_UI_")}
        gateway_env.update({
            "GYLD_UI_GLADE_NODE": address,
            "GYLD_UI_GLADE_SHARE": "ws-gyldan",
            "GYLD_UI_GLADE_KEY_FILE": str(key),
            "GYLD_UI_GLADE_BIN": str(supplier),
            "GYLD_UI_MOUNT_LABEL": "Transport label",
            "GYLD_UI_ROLES": json.dumps([{"id": role, "label": "Builder"}]),
        })
        if local_access:
            gateway_env["GYLD_UI_LOCAL_ACCESS"] = "1"
        else:
            gateway_env["GYLD_UI_TOKEN"] = token
        with (
            start(supplier_command, ready=f"serving {CHANNEL}", on_stderr=True),
            chdir(UI),
            start(["node", "--input-type=module", "-e", VITE, scratch / "vite-cache"],
                  ready="test viewer ", env=gateway_env) as viewer_port,
        ):
            settings = {"localAccess": local_access, "roleId": role, **expected}
            if not local_access:
                settings["token"] = token
            if screenshot is not None:
                settings["screenshot"] = str(screenshot)
            observed = browser_check(viewer_port, scratch, chrome, settings)

    assert_transient_node_storage(scratch, marker.encode("ascii"))
    verify_catalog(catalog, role, expected, observed)

    unconfigured_env = {name: value for name, value in os.environ.items() if not name.startswith("GYLD_UI_")}
    with (
        chdir(UI),
        start(["node", "--input-type=module", "-e", VITE, scratch / "vite-cache-unconfigured"],
              ready="test viewer ", env=unconfigured_env) as unconfigured_port,
    ):
        assert browser_check(unconfigured_port, scratch, chrome, {"unconfigured": True}) == {"unconfigured": True}


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--client", type=Path, default=DEFAULT_CLIENT, help="Gyld client checkout")
    parser.add_argument("--node", type=Path, required=True, help="Glade node binary")
    parser.add_argument("--supplier", type=Path, required=True, help="Gyldan Glade API binary")
    parser.add_argument("--chrome", type=Path, required=True, help="Chrome or Chromium binary")
    parser.add_argument("--screenshot", type=Path, help="Save a PNG of the live document details")
    parser.add_argument("--local-access", action="store_true", help="Open the live viewer without a browser token")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="gyld-live-viewer-") as location:
        smoke(
            args.client.resolve(strict=True),
            args.node.resolve(strict=True),
            args.supplier.resolve(strict=True),
            args.chrome.resolve(strict=True),
            Path(location),
            args.screenshot.resolve() if args.screenshot is not None else None,
            args.local_access,
        )
    print("Gryth streamed handle, task, document, and folder commands through Glade. The document marker is absent from Glade storage.")
    print("Native Shared retained both child handles, records, and receipts. The viewer showed both types after reload.")
    print("Chrome created empty folders, filed a document by drag and drop, and moved it using the form. The document and filed task survived reload.")
    print("Browser profiles kept separate handle selections until joining one viewer session. Overlay and COW writes stayed on their handles, and Desktop 5 started on Main.")
    print("The live panes used project data and Gryth appearance. An unconfigured gateway showed the connection state.")
