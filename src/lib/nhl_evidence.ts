import release from '../data/nhl_integrity.json';
export const MAX_QUOTE_MS=60*60*1000;
export function freshQuote(time:unknown,now=Date.now()){
  if(typeof time!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)$/i.test(time))return false;
  const age=now-Date.parse(time);
  return age>=0 && age<MAX_QUOTE_MS;
}
export function boundQuote(q:any,p:any,day:string,now=Date.now()){
  return !!p && !!q&&q.book?.toLowerCase()==='bet99' && !!p.gameId&&String(q.gameId)===String(p.gameId) &&
    String(q.playerId)===String(p.playerId) && q.team===p.team&&q.opp===p.opp&&q.date===day&&freshQuote(q.asOf,now);
}
export const dataVersion='MoneyPuck_'+release.cutoff;
export const modelVersion='nhl_fit_20261201_'+release.fit.slice(0,12);
export const cutoff=release.cutoff.replace(/^(....)(..)(..)$/, '$1-$2-$3');
export async function verifiedCsv(url:string,opts?:RequestInit){
  const file=url.split('/').pop()!;
  const digest=(release.files as Record<string,string>)[file];
  const res=await fetch(url,opts);
  if(!digest||!res.ok)throw Error('Missing NHL data '+file);
  const bytes=await res.arrayBuffer();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(b=>b.toString(16).padStart(2,'0')).join('');
  if(hash!==digest)throw Error('Incomplete or mixed NHL release '+file);
  return new Response(bytes);
}

export function provenance(){
  let overrides:any={};
  try{overrides=JSON.parse(localStorage.getItem('gatekeep_nhl_tuning_v2')||'{}')}catch{overrides='unavailable'}
  return {modelVersion,dataVersion,cutoff,overrides};
}
export function identity(legs:any[]){
  return legs.map(l=>JSON.stringify([String(l.gameId??''),String(l.playerId??l.playerName??l.player),
    ({sog:'shots',pts:'points'} as Record<string,string>)[l.market]??l.market,l.line,String(l.side).toUpperCase(),l.odds??null])).sort().join('|');
}
