import test from 'node:test';
import assert from 'node:assert/strict';
import { validateNarrative, signalNote } from '../src/brief.js';
import { memoTx, b58decode } from '../src/actions.js';
import { verifyTrade } from '../src/sol.js';
import { usd, pct } from '../src/fmt.js';
import { Transaction } from '@solana/web3.js';

const figs = { 't1.whale_net': { display: '$12.3K' }, 't1.chg_h24': { display: '+40%' } };

test('evidence checker accepts placeholder-only numbers', () => {
  const r = validateNarrative('Over the last day whales net-bought {t1.whale_net} of ABC while price moved {t1.chg_h24}.', figs, ['ABC']);
  assert.equal(r.ok, true);
});
test('evidence checker rejects typed digits', () => {
  assert.equal(validateNarrative('Whales bought $12,000 of ABC today, a large amount for it.', figs, ['ABC']).ok, false);
});
test('evidence checker rejects spelled-out numbers', () => {
  assert.equal(validateNarrative('Three whales bought {t1.whale_net} of ABC over the last day.', figs, ['ABC']).ok, false);
});
test('evidence checker rejects unknown placeholders', () => {
  assert.equal(validateNarrative('Whales bought {t1.made_up} of ABC over the last day, it seems.', figs, ['ABC']).ok, false);
});
test('ticker digits do not count as numbers', () => {
  assert.equal(validateNarrative('Whales net-bought {t1.whale_net} of GME2 over the last day, notably.', figs, ['GME2']).ok, true);
});

test('memo transaction deserializes and targets the Memo program', () => {
  const payer = 'CL5jDjD3qBWBjnXMGgoafswhJobS6xe5jo1uqthRcihn';
  const bh = 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k';
  const tx = Transaction.from(Buffer.from(memoTx(payer, bh, 'whaletrace:v1 test'), 'base64'));
  assert.equal(tx.feePayer.toBase58(), payer);
  assert.equal(tx.recentBlockhash, bh);
  assert.equal(tx.instructions.length, 1);
  assert.equal(tx.instructions[0].programId.toBase58(), 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
  assert.equal(Buffer.from(tx.instructions[0].data).toString(), 'whaletrace:v1 test');
  assert.equal(b58decode(payer).length, 32);
});

test('verifyTrade computes signer match and token delta', () => {
  const w = 'Wa11et1111111111111111111111111111111111111', m = 'Mint111111111111111111111111111111111111111';
  const tx = { slot: 5, blockTime: 1, transaction: { message: { accountKeys: [{ pubkey: w, signer: true }, { pubkey: 'x', signer: false }] } },
    meta: { err: null, fee: 5000, preTokenBalances: [{ owner: w, mint: m, uiTokenAmount: { uiAmountString: '10' } }], postTokenBalances: [{ owner: w, mint: m, uiTokenAmount: { uiAmountString: '25.5' } }] } };
  const v = verifyTrade(tx, w, m);
  assert.equal(v.ok, true); assert.equal(v.signerMatch, true); assert.equal(v.tokenDelta, 15.5);
  assert.equal(verifyTrade({ ...tx, meta: { ...tx.meta, err: { x: 1 } } }, w, m).ok, false);
});

test('formatters', () => {
  assert.equal(usd(1234567), '$1.23M'); assert.equal(usd(-5400), '-$5.4K'); assert.equal(pct(12.345), '+12.3%');
});

test('brief template never types a data number', () => {
  const s = { symbol: 'ABC', verdict: 'accumulation', netUsd: 1, whaleMin: 5000, figs: { largest: {}, verified: {}, buyer_sol: { value: 3 }, mint_auth: {}, freeze_auth: {} }, why: [{ text: 'price is up {chg_h24} over 24h' }], risks: [] };
  const n = signalNote(s);
  const stripped = (n.headline + n.body).replace(/\{[a-z0-9_]+\}/gi, '').replace(/\$5\.0K\+?/g, '').replace(/24h/g, '');
  assert.equal(/\d/.test(stripped), false, stripped);
});

import { checkDirections } from '../src/brief.js';
test('direction checker catches a narrative that contradicts the data', () => {
  const toks = [{ id: 't1', symbol: 'ABC', verdict: 'distribution' }, { id: 't2', symbol: 'XYZ', verdict: 'accumulation' }];
  assert.equal(checkDirections('ABC saw a net whale buy of {t1.whale_net}.', toks).ok, false);
  assert.equal(checkDirections('Whales were distributing ABC, net {t1.whale_net}. XYZ saw accumulation of {t2.whale_net}.', toks).ok, true);
  assert.equal(checkDirections('Whales dumped XYZ worth {t2.whale_net}.', toks).ok, false);
});
