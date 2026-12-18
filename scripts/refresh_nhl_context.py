"""Derive context CSVs from MoneyPuck season files. No fitting, network, or historical writes."""
import csv, hashlib, json, statistics
from pathlib import Path
root=Path(__file__).resolve().parents[1]
data=root/'public/data'
def rows(tag):
    with (data/f'nhl_2026_{tag}.csv').open(encoding='utf-8-sig') as f:
        return list(csv.DictReader(f))
def rate(n,d):
    return float(n)/float(d) if float(d)>0 else 0
def per60(r,k):
    return 3600*rate(r[k],r.get('icetime',r.get('iceTime')))
def write(name,records):
    path=data/f'nhl_{name}.csv'
    with path.open() as f: header=next(csv.reader(f))
    assert records and all(len(x)==len(header) for x in records)
    with path.open('w',newline='') as f:
        w=csv.writer(f);w.writerow(header)
        w.writerows([[round(v,8) if isinstance(v,float) else v for v in row] for row in records])
    print(name,len(records))
teams=[r for r in rows('teams_season') if r['situation']=='all']
assert len(set(r['team'] for r in teams))==len(teams)==32
mean=statistics.mean(per60(r,'shotsOnGoalAgainst') for r in teams)
defs=[[r['team'],r['games_played'],per60(r,'shotsOnGoalAgainst'),per60(r,'xGoalsAgainst'),per60(r,'highDangerShotsAgainst'),per60(r,'shotsOnGoalAgainst')/mean] for r in teams]
goalies=[]
for r in rows('goalies_season'):
    if r['situation']!='all' or float(r['ongoal'])<=0: continue
    sv=1-rate(r['goals'],r['ongoal'])
    tier='elite' if sv>=.916 else 'above_average' if sv>=.908 else 'below_average' if sv<=.899 else 'average'
    goalies.append([r['name'],r['team'],r['games_played'],sv,per60(r,'xGoals'),rate(r['ongoal'],r['games_played']),tier])
s={(r['playerId'],r['situation']):r for r in rows('skaters_season')}
pp=[];es=[];sq=[]
for (pid,sit),r in s.items():
    if sit!='all':continue
    power=s[pid,'5on4'];even=s[pid,'5on5']
    info=[r['name'],r['team']]; gp=int(r['games_played'])
    p=rate(power['icetime'],60*gp);e=rate(even['icetime'],60*gp)
    pp.append(info+['PP1' if p>=2.6 else 'PP2' if p>=1.1 else 'NONE',p,per60(power,'I_F_shotsOnGoal'),per60(power,'I_F_points')])
    defense=r['position']=='D'
    rank=1 if e>=(18 if defense else 14.8) else 2 if e>=(14.5 if defense else 12.2) else 3
    es.append(info+[('Pair ' if defense else 'Line ')+str(rank),e,rank])
    sq.append(info+[per60(r,'I_F_highDangerShots'),'',rate(r['I_F_xGoals'],r['I_F_shotsOnGoal'])])
logs=rows('gbg_sog_form');gl=rows('gbg_goalies')
assert {(r['gameId'],r['gameDate']) for r in logs}=={(r['gameId'],r['gameDate']) for r in gl}
assert all(r['opposingTeam']!='OPP' for r in logs)
write('team_defense',defs);write('goalie_rates',goalies);write('pp_usage',pp);write('es_usage',es);write('shot_quality',sq)
hashfile=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
(data/'nhl_release.json').write_text(json.dumps(dict(source='MoneyPuck.com',cutoff=max(r['gameDate'] for r in logs),fit=hashfile(root/'src/data/nhl_fit.ts'),files={f.name:hashfile(f) for f in sorted(data.glob('nhl_*.csv'))}),indent=2)+'\n')

# Pin the approved CSV hashes in the matching client build.
(root/'src/data/nhl_integrity.json').write_bytes((data/'nhl_release.json').read_bytes())
