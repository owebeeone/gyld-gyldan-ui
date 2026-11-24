import { LiveRecords } from '../live-records';
import { registerView, TOOL, useLocation } from '../links';

function Documents() {
  const { location, select } = useLocation();
  return <LiveRecords kind="document" location={location} select={select} />;
}

registerView(TOOL.documents, 'Documents', 'detail', Documents);
