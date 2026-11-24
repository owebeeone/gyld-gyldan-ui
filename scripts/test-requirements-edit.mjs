import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { withChrome, waitFor } from './test-live-viewer.mjs';

const chrome = process.argv[2] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const directory = await mkdtemp(join(tmpdir(), 'gyld-folder-results-'));
const connection = `
export const LIVE_HANDLE_ID = 'gyld-live';
export class GyldCommandError extends Error { constructor(code,message) { super(message); this.code=code; } }
const docId='11111111-1111-4111-8111-111111111111';
const first='22222222-2222-4222-8222-222222222222';
const second='33333333-3333-4333-8333-333333333333';
const state=window.__editor={docId,first,second,calls:[],receipts:{},sequence:1,uncertainNext:false,
  document:{id:docId,concept:'RequirementsDocument',title:'Release requirements',body:'Original body',description:'Release scope',revision:'d1',editable:true,requirement_priority:{choices:['must-have','should-have','could-have','urgent-from-concept'],required:false}},
  rows:[{id:first,revision:'r1',statement:'First requirement',acceptance_criteria:'Complete criteria '.repeat(300)+'END OF FULL CRITERIA',priority:'must-have',status:'draft'},
    {id:second,revision:'r2',statement:'Second requirement',acceptance_criteria:'Second criteria',priority:'must-have XXX',status:'draft'}]};
state.rows[0].present_in=[{id:'parent',label:'Project parent',mounted:true},{id:'child',label:'Work handle',mounted:false}];
state.rows[1].present_in=[{id:'parent',label:'Project parent',mounted:true},{id:'child',label:'Work handle',mounted:false}];
state.rows[1].differs_from_parent=true;
const mount={mountId:'test-mount',label:'Project handle',roles:[]};
const authority={};
const context={mount,activeHandleId:null,cacheRevision:1,cacheAuthority:authority,selectingHandle:false,
  invoke:async request=>{
    state.calls.push(structuredClone(request));
    if(request.op==='workspace.get') { return {project:{id:docId,title:'Test project'},handle:{id:docId,label:'Project handle'},read_only:false}; }
    if(request.op==='document.get') {
      if(state.failReadNext) { state.failReadNext=false; throw new GyldCommandError('unavailable','Could not refresh saved values'); }
      return structuredClone(state.document);
    }
    if(request.op==='document.requirements') {
      if(request.args.expected_revision && request.args.expected_revision!==state.document.revision) { throw new GyldCommandError('conflict','Document changed'); }
      return {items:structuredClone([state.rows[request.args.after?1:0]]),document_revision:state.document.revision,next_after:request.args.after?null:first};
    }
    if(request.op==='command.status') { return state.receipts[request.args.request_id]??{request_id:request.args.request_id,status:'unresolved'}; }
    if(request.op==='document.update') {
      if(state.receipts[request.request_id]) { return state.receipts[request.request_id]; }
      const args=request.args;
      const update=args.requirement_update;
      const row=update&&state.rows.find(row=>row.id===update.record_id);
      if(args.expected_revision!==state.document.revision || (row&&row.revision!==update.expected_revision)) { throw new GyldCommandError('conflict','The record changed'); }
      state.sequence++;
      state.document={...state.document,title:args.title,body:args.body,description:args.description,revision:'d'+state.sequence};
      if(row) { Object.assign(row,{statement:update.statement,acceptance_criteria:update.acceptance_criteria,priority:update.priority||null,revision:'r'+state.sequence}); }
      const receipt={request_id:request.request_id,records:{document:docId,...(row?{requirement:row.id}:{})}};
      state.receipts[request.request_id]=receipt;
      if(state.uncertainNext) { state.uncertainNext=false; throw new GyldCommandError('outcome_unknown','The save outcome is unknown'); }
      return receipt;
    }
    throw new Error('Unexpected request '+request.op);
  }};
export function useGyldConnection() { return context; }
`;
const fixture = `
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {LiveRecords} from '/src/live-records';
import {WorkspaceMetadataProvider} from '/src/workspace-views';
import '/src/viewer.css';
function Fixture() {
  const [location,select]=useState({mountId:'test-mount',handleId:'gyld-live',recordId:'11111111-1111-4111-8111-111111111111'});
  return <LiveRecords kind="document" location={location} select={select}/>;
}
createRoot(document.getElementById('root')).render(<WorkspaceMetadataProvider><Fixture/></WorkspaceMetadataProvider>);
`;

const server = await createServer({
  configLoader: 'native', cacheDir: join(directory, 'vite'),
  optimizeDeps: { entries: [], noDiscovery: true,
    include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
  server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'requirements-edit-fixture', enforce: 'pre',
    resolveId(id) {
      if (id === './live-connection' || id === '../live-connection') {
        return '\0requirements-edit-connection';
      }
      if (id === '/__requirements-edit-test.tsx') {
        return id;
      }
    },
    load(id) {
      if (id === '\0requirements-edit-connection') {
        return connection;
      }
      if (id === '/__requirements-edit-test.tsx') {
        return fixture;
      }
    },
    configureServer(app) {
      app.middlewares.use(async (request, response, next) => {
        if (request.url?.split('?')[0] !== '/__requirements-edit-test') {
          next();
          return;
        }
        response.setHeader('Content-Type', 'text/html');
        response.end(await app.transformIndexHtml('/__requirements-edit-test',
          '<!doctype html><html><head><link rel="icon" href="data:,"></head><body style="margin:0"><div id="root" style="height:100vh"></div>'
          + '<script type="module" src="/__requirements-edit-test.tsx"></script></body></html>'));
      });
    },
  }],
});

try {
  await server.listen();
  const url=`http://127.0.0.1:${server.httpServer.address().port}/__requirements-edit-test`;
  await withChrome(chrome,join(directory,'chrome-'),async page=>{
    await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride',{width:800,height:1000,deviceScaleFactor:1,mobile:false});
    const errors=[];
    page.observe('Runtime.exceptionThrown',event=>errors.push(event.exceptionDetails.exception?.description??event.exceptionDetails.text));
    const evaluate=async expression=>{
      const reply=await page.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if(reply.exceptionDetails) { throw new Error(reply.exceptionDetails.exception?.description??reply.exceptionDetails.text); }
      return reply.result.value;
    };
    const click=label=>evaluate(`(() => {
      const button=[...document.querySelectorAll('button')].find(n=>!n.disabled&&(n.getAttribute('aria-label')===${JSON.stringify(label)}||n.textContent===${JSON.stringify(label)}));
      if(!button) { return false; } button.click(); return true;
    })()`);
    const set=async(selector,value)=>{
      assert.equal(await evaluate(`(() => {
        const input=document.querySelector(${JSON.stringify(selector)});
        if(!input||input.disabled) { return false; }
        const prototype=input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:input instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype,'value').set.call(input,${JSON.stringify(value)});
        input.dispatchEvent(new Event(input instanceof HTMLSelectElement?'change':'input',{bubbles:true})); return true;
      })()`),true,selector);
    };
    const field=(id,name)=>`[data-requirement-id="${id}"] [name="${name}"]`;
    const first='22222222-2222-4222-8222-222222222222';
    const second='33333333-3333-4333-8333-333333333333';
    const waitReady=()=>waitFor('full requirements editor',()=>evaluate(`document.querySelectorAll('form[aria-label="Edit requirements document"] fieldset[data-requirement-id]').length===2&&!document.querySelector('form[aria-label="Edit requirements document"]>fieldset').disabled`));
    await page.send('Page.navigate',{url});
    await waitFor('requirement provenance in reading view',()=>evaluate(`!!document.querySelector('.gyld-requirement [data-record-handle-id="parent"]')`));
    await waitFor('edit document action',()=>click('Edit document'));
    await waitReady();
    assert.equal(await evaluate(`!!document.querySelector('fieldset[data-requirement-id="'+window.__editor.second+'"] .gyld-record-handles')`),false);
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field(first,'acceptance_criteria'))}).value.endsWith('END OF FULL CRITERIA')`),true);
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field(first,'acceptance_criteria'))}).value.length>4000`),true);
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field(second,'priority'))}).tagName`),'SELECT');
    assert.equal(await evaluate(`document.body.textContent.includes('Invalid stored priority')`),true);
    await set('textarea[name="body"]','Invalid attempt body');
    await click('Save requirement 2 and document');
    assert.equal(await evaluate(`window.__editor.calls.filter(c=>c.op==='document.update').length`),0);
    assert.equal(await evaluate(`document.querySelector('[data-requirement-id="'+window.__editor.second+'"] [role="alert"]').textContent.includes('Nothing was saved')`),true);
    await set(field(second,'priority'),'should-have');
    await set('textarea[name="body"]','Original body');
    await set(field(first,'priority'),'urgent-from-concept');
    await set('input[name="title"]','Edited document title');
    await set(field(first,'statement'),'Updated first');
    await set(field(second,'statement'),'Pending second');
    await click('Save requirement 1 and document');
    await waitFor('atomic first save',()=>evaluate(`document.body.textContent.includes('Requirement and document saved together.')&&!document.querySelector('form>fieldset').disabled`));
    assert.equal(await evaluate(`window.__editor.calls.filter(c=>c.op==='document.update').length`),1);
    assert.deepEqual(await evaluate(`(() => {const x=window.__editor;return [x.document.title,x.rows[0].statement,x.rows[1].statement];})()`),['Edited document title','Updated first','Second requirement']);
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field(second,'statement'))}).value`),'Pending second');
    await evaluate('window.__editor.uncertainNext=true');
    await click('Save requirement 2 and document');
    await waitFor('uncertain save freeze',()=>evaluate(`!![...document.querySelectorAll('button')].find(n=>n.textContent==='Check save status'&&!n.disabled)&&document.querySelector('form>fieldset').disabled`));
    await click('Check save status');
    await waitReady();
    assert.equal(await evaluate(`window.__editor.calls.filter(c=>c.op==='document.update').length`),2);
    assert.equal(await evaluate(`window.__editor.rows[1].statement`),'Pending second');
    await set(field(first,'acceptance_criteria'),'Unsaved conflict edit');
    await set(field(second,'statement'),'Other retained draft');
    await set('input[name="title"]','Do not commit this title');
    await evaluate(`window.__editor.rows[0].revision='concurrent';window.__editor.rows[0].acceptance_criteria='Other editor criteria'`);
    await click('Save requirement 1 and document');
    await waitFor('conflict retained drafts',()=>evaluate(`!![...document.querySelectorAll('button')].find(n=>n.textContent.includes('Reload document and selected requirement')&&!n.disabled)`));
    assert.equal(await evaluate(`window.__editor.document.title`),'Edited document title');
    await click('Reload document and selected requirement; keep other drafts');
    await waitReady();
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field(first,'acceptance_criteria'))}).value`),'Other editor criteria');
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field(second,'statement'))}).value`),'Other retained draft');
    await set('textarea[name="body"]','Document-only body change');
    await evaluate('window.__editor.failReadNext=true');
    await click('Save document');
    await waitFor('confirmed save with failed refresh',()=>evaluate(`document.body.textContent.includes('Save confirmed.')&&document.querySelector('form>fieldset').disabled`));
    assert.equal(await evaluate(`window.__editor.calls.filter(c=>c.op==='document.update').length`),4);
    await click('Reload document and selected requirement; keep other drafts');
    await waitReady();
    assert.equal(await evaluate(`window.__editor.document.body`),'Document-only body change');
    assert.equal(await evaluate(`window.__editor.rows[1].statement`),'Pending second');
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field(second,'statement'))}).value`),'Other retained draft');
    const writes=await evaluate(`window.__editor.calls.filter(c=>c.op==='document.update')`);
    assert.equal(writes.length,4);
    assert.equal(writes[0].args.requirement_update.record_id,first);
    assert.equal(writes[0].args.requirement_update.priority,'urgent-from-concept');
    assert.equal(writes[1].args.requirement_update.record_id,second);
    assert.equal(writes[3].args.requirement_update,undefined);
    assert.ok(writes[1].args.expected_revision!==writes[0].args.expected_revision,'Use the fresh document revision after each save');
    await page.send('Emulation.setDeviceMetricsOverride',{width:500,height:1000,deviceScaleFactor:1,mobile:false});
    const image=await page.send('Page.captureScreenshot',{format:'png'});
    await writeFile('/tmp/gyld-requirements-edit-form.png',Buffer.from(image.data,'base64'));
    await click('Discard remaining edits');
    await waitFor('document view after editing',()=>evaluate(`!document.querySelector('form[aria-label="Edit requirements document"]')&&document.body.textContent.includes('Document-only body change')`));
    assert.equal(await evaluate(`window.__editor.calls.filter(c=>c.op==='document.update').length`),4);
    assert.deepEqual(errors,[]);
    console.log('Requirements editor browser checks passed: full paginated text, atomic saves, retained drafts, conflict reload, uncertain outcomes and document-only save.');
  });
} finally {
  await server.close();
  await rm(directory,{recursive:true,force:true});
}
