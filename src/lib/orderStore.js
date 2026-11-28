'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {fault} = require('./a402');

class OrderStore {
  constructor(filename) {
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), {recursive: true});
    this.db = new DatabaseSync(filename);
    this.running = new Map();
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS orders(out_trade_no TEXT PRIMARY KEY, trade_no TEXT UNIQUE, intent_scope TEXT NOT NULL, intent_id TEXT,
      state TEXT NOT NULL CHECK(state IN ('PENDING_PAYMENT','PAID_RUNNING','PENDING_CONFIRM','FULFILLED','RETRYABLE')),
      amount TEXT NOT NULL, pay_before TEXT NOT NULL, claim_hash TEXT NOT NULL, resource_id TEXT NOT NULL, snapshot TEXT NOT NULL, bill TEXT NOT NULL, report TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS order_intent ON orders(intent_scope,intent_id);`);
  }
  transaction(run) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = run(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  get(number) { return this.db.prepare('SELECT * FROM orders WHERE out_trade_no=?').get(number); }
  pending(claim, scope, intent, now, makeBill) {
    return this.transaction(() => {
      const old = intent && this.db.prepare('SELECT * FROM orders WHERE intent_scope=? AND intent_id=?').get(scope, intent);
      if (old) {
        if (old.claim_hash !== claim.claim_hash || old.state !== 'PENDING_PAYMENT') throw fault(409, 'INTENT_CONFLICT');
        if (Date.parse(old.pay_before) > now) return JSON.parse(old.bill);
        this.db.prepare('UPDATE orders SET intent_id=NULL WHERE out_trade_no=?').run(old.out_trade_no);
      }
      const invoice = makeBill();
      const {out_trade_no, amount, pay_before, resource_id} = invoice.protocol;
      this.db.prepare(`INSERT INTO orders (out_trade_no,intent_scope,intent_id,state,amount,pay_before,claim_hash,resource_id,snapshot,bill)
        VALUES (?,?,?,'PENDING_PAYMENT',?,?,?,?,?,?)`).run(out_trade_no, scope, intent, amount, pay_before, claim.claim_hash, resource_id, JSON.stringify(claim), JSON.stringify(invoice));
      return invoice;
    });
  }
  bind(number, trade, now) {
    return this.transaction(() => {
      const order = this.get(number);
      if (order.trade_no && order.trade_no !== trade || this.db.prepare('SELECT 1 FROM orders WHERE trade_no=? AND out_trade_no<>?').get(trade, number)) throw fault(409, 'TRADE_CONFLICT');
      if (order.state === 'PENDING_PAYMENT' && Date.parse(order.pay_before) <= now) throw fault(402, 'ORDER_EXPIRED');
      if (['PENDING_PAYMENT','RETRYABLE'].includes(order.state)) this.db.prepare("UPDATE orders SET trade_no=?,state='PAID_RUNNING' WHERE out_trade_no=?").run(trade, number);
      return this.get(number);
    });
  }
  transition(number, from, to, report = null) {
    if (!this.db.prepare('UPDATE orders SET state=?,report=COALESCE(?,report) WHERE out_trade_no=? AND state=?').run(to, report && JSON.stringify(report), number, from).changes) throw fault(409, 'STATE_CONFLICT');
  }
  async fulfill(number, trade, now, generate, confirm) {
    const order = this.bind(number, trade, now);
    if (order.state === 'FULFILLED') return {content: JSON.parse(order.report), already_fulfilled: true};
    if (!this.running.has(number)) {
      const task = Promise.resolve().then(async () => {
        let content;
        if (order.state === 'PENDING_CONFIRM') content = JSON.parse(order.report);
        else {
          try { content = await generate(order); }
          catch (error) { this.transition(number, 'PAID_RUNNING','RETRYABLE'); throw error; }
          this.transition(number,'PAID_RUNNING','PENDING_CONFIRM',content);
        }
        try { await confirm(); } catch { throw fault(502, 'FULFILLMENT_CONFIRM_FAILED'); }
        this.transition(number,'PENDING_CONFIRM','FULFILLED');
        return {content, already_fulfilled: false};
      }).finally(() => this.running.delete(number));
      this.running.set(number, task);
    }
    return this.running.get(number);
  }
}
module.exports = {OrderStore};
