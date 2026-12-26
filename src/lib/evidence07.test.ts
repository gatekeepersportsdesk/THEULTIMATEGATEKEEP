import test from 'node:test';
import assert from 'node:assert/strict';
import {manualLineTime,manualPriceInput,lineupUsable} from './nhl_evidence';
const now=Date.parse('2026-12-21T20:00:00Z');
test('manual line cannot extend opposite side or reuse expired/future checks',()=>{
 const old=new Date(now-3550000).toISOString();
 assert.equal(manualLineTime(old,-110,now,now),old);
 assert.equal(manualLineTime(old,-110,now,now+50000),undefined);
 assert.equal(manualLineTime(undefined,null,now-3600000,now),undefined);
 assert.equal(manualLineTime(undefined,null,now+1,now),undefined);
 assert.equal(manualLineTime(undefined,null,now,now),new Date(now).toISOString());
});
test('lineup expires at start or six hours, whichever comes first',()=>{
 const future=new Date(now+1000).toISOString();
 assert.equal(lineupUsable(now,future,now),true);
 for(const t of [now+1,now-21600000,0])assert.equal(lineupUsable(t,future,now),false);
 assert.equal(lineupUsable(now,future,now+1000),false);
 assert.equal(lineupUsable(now,'',now),false);
});
test('price entry rejects fractions and malformed input',()=>{
 for(const s of ['100.5','1e3','99','-95','abc'])assert.equal(manualPriceInput(s),undefined);
 assert.equal(manualPriceInput('−125'),-125);assert.equal(manualPriceInput('+110'),110);assert.equal(manualPriceInput(''),null);
});
