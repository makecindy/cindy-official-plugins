'use strict';
// UDIDs are case-insensitive. Keep validation at each existing input boundary;
// use one spelling for comparisons, saved bindings, jobs and lock keys.
const deviceId = value => typeof value === 'string' ? value.toUpperCase() : value;
// A device to act on or save as a choice, from a `devices` result. `stale` rows are the phones of an
// earlier read: good enough to show, never to decide with. When the phones could not be read this
// time, say so instead of calling the device missing. Null: everything was read and it is not there.
function confirmedDevice(result, id) {
  const row = result.devices.find(d => deviceId(d.udid) === deviceId(id));
  if (row && !row.stale) return row;
  if (row || result.platformErrors?.some(e => e.platform === 'physical')) {
    throw Object.assign(Error('The phone list could not be read this time, so the current state of this device is unconfirmed. Nothing was changed. Retry shortly.'),
      {code:'DEVICE_UNCONFIRMED', execution:'not_executed'});
  }
  return null;
}
module.exports = {deviceId, confirmedDevice};
