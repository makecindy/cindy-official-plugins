// Only these JSON operations can be addressed by the smart bot connection. In
// particular, discovery cannot grant new access to another service or URL.
const OFFICE_READS = new Set([
  'identity/whoami',
  'contact/users/search',
  'message/aibot/sessions/list',
  'doc/search', 'doc/contents/get', 'doc/minds/get', 'doc/flowcharts/pages/list',
  'sheet/get', 'sheet/ranges/get',
  'smartsheet/get', 'smartsheet/sheets/list', 'smartsheet/fields/list', 'smartsheet/views/list',
  'smartsheet/records/list', 'smartsheet/records/query', 'smartsheet/charts/list',
  'calendar/schedules/list', 'calendar/schedules/get', 'calendar/schedules/search', 'calendar/schedules/free/list',
  'meeting/list', 'meeting/get', 'meeting/search', 'meeting/original/get', 'meeting/rooms/buildings/list', 'meeting/rooms/search',
  'todo/list', 'todo/get', 'mail/search', 'mail/get', 'disk/files/list', 'disk/files/search', 'disk/files/get',
]);
const OFFICE_WRITES = new Set([
  'message/aibot/send',
  'doc/create', 'doc/contents/append', 'doc/contents/overwrite', 'doc/names/update',
  'sheet/create', 'sheet/cells/batchset', 'sheet/contents/update', 'sheet/rows/append', 'sheet/subsheets/add', 'sheet/subsheets/delete',
  'smartsheet/create', 'smartsheet/records/add', 'smartsheet/records/update', 'smartsheet/records/delete',
  'smartsheet/sheets/add', 'smartsheet/sheets/update', 'smartsheet/sheets/delete',
  'smartsheet/fields/add', 'smartsheet/fields/update', 'smartsheet/fields/delete',
  'smartsheet/views/add', 'smartsheet/views/update', 'smartsheet/views/delete',
  'smartsheet/charts/add', 'smartsheet/charts/update', 'smartsheet/charts/delete',
  'calendar/schedules/create', 'calendar/schedules/update', 'calendar/schedules/cancel',
  'meeting/create', 'meeting/update', 'meeting/cancel', 'todo/create', 'todo/update', 'todo/delete', 'todo/finish',
  'mail/send', 'disk/files/rename', 'disk/folders/create',
]);
// Operations requiring explicit user confirmation of target and content before execution.
const OFFICE_CONFIRM = new Set(['mail/send', 'message/aibot/send', 'sheet/cells/batchset']);
const OFFICE_MODULES = [...new Set([...OFFICE_READS].map((path) => path.split('/')[0]))];

if (typeof module !== 'undefined') module.exports = { OFFICE_READS, OFFICE_WRITES, OFFICE_MODULES, OFFICE_CONFIRM };
