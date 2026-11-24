import { LiveRecords } from '../live-records';
import { registerView, TOOL, useLocation } from '../links';

function Tasks() {
  const { location, select } = useLocation();
  return <LiveRecords kind="task" location={location} select={select} />;
}

registerView(TOOL.tasks, 'Tasks', 'detail', Tasks);
