import { fail, requestId } from './core.mjs';

export class Store {
  constructor(fs) { this.fs = fs; this.queues = new Map(); }
  async get(id) {
    const response = await this.fs({ op: 'read', root: 'data', path: `helping/requests/${requestId(id)}.json` });
    if (!response.ok) {
      if (response.errorCode === 'NOT_FOUND') return null;
      fail('STORAGE_UNAVAILABLE', '求助记录无法读取，已停止操作，请恢复存储后重试。');
    }
    let record;
    try { record = JSON.parse(response.content); } catch { fail('STORAGE_INVALID', '求助记录损坏，请保留文件并联系维护者。'); }
    if (record?.schema !== 1 || record.id !== id || !record.sessionId || !record.fields || !Number.isInteger(record.revision) ||
        !['draft', 'unknown', 'sent', 'resolved'].includes(record.state) ||
        (record.state === 'unknown' && (!Number.isFinite(record.firstAttempt) || !record.payload || record.payload.uuid !== record.id)) ||
        (['sent', 'resolved'].includes(record.state) && (!record.receipt?.messageId || !record.receipt?.chatId)))
      fail('STORAGE_INVALID', '求助记录格式不兼容，请保留文件并联系维护者。');
    return record;
  }
  async put(record) {
    const response = await this.fs({ op: 'write', root: 'data', path: `helping/requests/${requestId(record.id)}.json`, content: JSON.stringify(record) });
    if (!response.ok) fail('STORAGE_UNAVAILABLE', '求助记录未能保存，请恢复存储后核对原请求。');
  }
  serial(id, operation) {
    requestId(id);
    const previous = this.queues.get(id) || Promise.resolve();
    const next = previous.catch(function () {}).then(operation);
    this.queues.set(id, next);
    const queues = this.queues;
    function release() { if (queues.get(id) === next) queues.delete(id); }
    next.then(release, release);
    return next;
  }
}
