import test from 'node:test';
import assert from 'node:assert/strict';
import {forecastStats,groupTickets} from './selector_history';
const row=(day:number,result:string,p:number|null,n=2)=>({t:{date:'2026-12-0'+day,id:String(day),legs:Array(n),bookAmerican:150},legs:[],source:'Locked main',result,p,net:null} as any);
test('matched gap, Brier, time order, unpriced tickets and size separation',()=>{
 const rows=[row(2,'Loss',.5),row(4,'Win',.75),row(1,'Loss',null),row(3,'Pending',.9)];
 const a=forecastStats(rows);
 assert.equal(a.gap,-.125);assert.equal(a.brier,.15625);assert.equal(a.longest,2);assert.equal(a.decimal,null);
 assert.equal(groupTickets([...rows,row(5,'Loss',.4,3)]).length,2);
});
test('unresolved tickets have no accuracy score',()=>{
 assert.equal(forecastStats([row(2,'Review',.8)]).brier,null);
});
