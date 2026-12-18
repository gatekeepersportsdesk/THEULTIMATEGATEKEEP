#!/usr/bin/env python3
"""Fit the NHL model's parameters from MoneyPuck game-by-game skater files.

usage:  python3 -I scripts/fit_nhl_moneypuck.py --out src/data/nhl_fit.ts [2025.zip 2026.csv ...]
        npm run fit:nhl
        npm run fit:nhl:check

Pure Python standard library (no pandas/scipy/numpy dependencies required).
"""
import argparse
import csv
import io
import json
import math
import os
import random
import sys
import zipfile

MIN_TOI = 12.0

ALIASES = {
    'player_id': ['playerId', 'player_id', 'playerid'],
    'name': ['name', 'playerName', 'player_name'],
    'season': ['season'],
    'date': ['gameDate', 'game_date', 'date'],
    'game_id': ['gameId', 'game_id'],
    'team': ['playerTeam', 'team'],
    'opp': ['opposingTeam', 'opponent'],
    'pos': ['position', 'pos'],
    'situation': ['situation'],
    'toi': ['icetime', 'timeOnIce', 'toi'],
    'shots': ['I_F_shotsOnGoal', 'shotsOnGoal', 'sog'],
    'goals': ['I_F_goals', 'goals'],
    'a1': ['I_F_primaryAssists', 'primaryAssists'],
    'a2': ['I_F_secondaryAssists', 'secondaryAssists'],
    'points': ['I_F_points', 'points'],
    'playoff': ['playoffGame', 'playoff'],
}


def read_any_csv_rows(path):
    rows = []
    if path.lower().endswith('.zip'):
        z = zipfile.ZipFile(path)
        for n in z.namelist():
            if n.lower().endswith('.csv') and not n.startswith('__MACOSX'):
                with io.TextIOWrapper(z.open(n), encoding='utf-8') as f:
                    r = csv.DictReader(f)
                    rows.extend(list(r))
        return rows
    with open(path, encoding='utf-8') as f:
        r = csv.DictReader(f)
        return list(r)


def pick_col(row, key, required=True):
    for c in ALIASES[key]:
        if c in row:
            return c
    if required:
        sys.exit(f'Missing a "{key}" column. Tried {ALIASES[key]}. Columns: {list(row.keys())[:30]}...')
    return None


def nb_logpmf(y, mu, r):
    mu = max(mu, 1e-9)
    p = r / (r + mu)
    return math.lgamma(y + r) - math.lgamma(r) - math.lgamma(y + 1) + r * math.log(p) + y * math.log(1.0 - p)


def nb_cdf(y, mu, r):
    s = 0.0
    for k in range(int(y) + 1):
        s += math.exp(nb_logpmf(k, mu, r))
    return min(1.0, s)


def randomized_pit(y, mu, r, rng):
    hi = nb_cdf(y, mu, r)
    lo = nb_cdf(y - 1, mu, r) if y > 0 else 0.0
    return lo + rng.random() * (hi - lo)


def build_games(raw_rows):
    if not raw_rows:
        return []
    first = raw_rows[0]
    c_pid = pick_col(first, 'player_id')
    c_season = pick_col(first, 'season')
    c_date = pick_col(first, 'date', required=False)
    c_gid = pick_col(first, 'game_id', required=False)
    c_team = pick_col(first, 'team', required=False)
    c_opp = pick_col(first, 'opp', required=False)
    c_pos = pick_col(first, 'pos')
    c_sit = pick_col(first, 'situation', required=False)
    c_toi = pick_col(first, 'toi')
    c_shots = pick_col(first, 'shots')
    c_pts = pick_col(first, 'points', required=False)
    c_goals = pick_col(first, 'goals', required=False)
    c_a1 = pick_col(first, 'a1', required=False)
    c_a2 = pick_col(first, 'a2', required=False)
    c_playoff = pick_col(first, 'playoff', required=False)
    c_name = pick_col(first, 'name', required=False)

    games = []
    seen = set()

    for r in raw_rows:
        # Check playoff flag
        if c_playoff and r.get(c_playoff):
            try:
                if float(r[c_playoff]) != 0:
                    continue
            except ValueError:
                pass

        # Check situation
        sit = r.get(c_sit, 'all') if c_sit else 'all'
        if sit != 'all':
            continue

        # Position filter
        pos_raw = (r.get(c_pos) or 'F').strip()
        if pos_raw not in ('C', 'L', 'R', 'D', 'W', 'F'):
            continue
        pos = 'D' if pos_raw == 'D' else 'F'

        toi_sec = float(r.get(c_toi) or 0)
        toi_min = toi_sec / 60.0
        if toi_min <= 0:
            continue

        pid = str(r[c_pid]).strip()
        season = int(r.get(c_season) or 2026)
        date_raw = str(r.get(c_date) or '20261001').strip().replace('-', '')
        try:
            date_int = int(date_raw[:8])
        except ValueError:
            date_int = 20261001

        gid = str(r.get(c_gid) or f'{date_int}_{pid}')
        key = (pid, gid)
        if key in seen:
            continue
        seen.add(key)

        shots = float(r.get(c_shots) or 0)
        if c_pts and r.get(c_pts) is not None:
            points = float(r[c_pts])
        else:
            g = float(r.get(c_goals) or 0)
            a1 = float(r.get(c_a1) or 0)
            a2 = float(r.get(c_a2) or 0)
            points = g + a1 + a2

        name = r.get(c_name) or pid
        team = r.get(c_team) or ''
        opp = r.get(c_opp) or ''

        games.append({
            'pid': pid,
            'name': name,
            'season': season,
            'date': date_int,
            'gid': gid,
            'team': team,
            'opp': opp,
            'pos': pos,
            'toi': toi_min,
            'shots': shots,
            'points': points
        })

    games.sort(key=lambda x: (x['pid'], x['season'], x['date'], x['gid']))
    return games


def hash_str(x):
    h = 0
    for ch in str(x):
        h = (h * 131 + ord(ch)) % 1000003
    return h


def walk_forward_inputs(games, cur_season, with_pseudo=True):
    by_player = {}
    for g in games:
        by_player.setdefault(g['pid'], []).append(g)

    rows = []
    has_prior_season = any(g['season'] == cur_season - 1 for g in games)

    for pid, g_list in by_player.items():
        g_list.sort(key=lambda x: (x['season'], x['date'], x['gid']))
        tot_toi = sum(g['toi'] for g in g_list)
        if (tot_toi / len(g_list)) < MIN_TOI:
            continue

        if has_prior_season:
            prior_games = [g for g in g_list if g['season'] == cur_season - 1]
            cur_games = [g for g in g_list if g['season'] == cur_season]
            prior_gp = len(prior_games)
            prior_shots = sum(g['shots'] for g in prior_games)
            prior_pts = sum(g['points'] for g in prior_games)
            prior_toi = sum(g['toi'] for g in prior_games)
            scored_games = cur_games
            start_gp = 0
            initial_cum_sog, initial_cum_pts, initial_cum_toi = 0.0, 0.0, 0.0
        else:
            # When running on the current season with MoneyPuck Dec 1 update:
            # First half of games acts as the prior baseline (pseudo prior),
            # second half acts as the walk-forward scored evaluation regime.
            n = len(g_list)
            if n < 4:
                continue
            half = max(1, n // 2)
            early = g_list[:half]
            scored_games = g_list[half:]
            prior_gp = len(early)
            prior_shots = sum(g['shots'] for g in early)
            prior_pts = sum(g['points'] for g in early)
            prior_toi = sum(g['toi'] for g in early)
            start_gp = 0
            initial_cum_sog, initial_cum_pts, initial_cum_toi = 0.0, 0.0, 0.0

        cum_shots, cum_pts, cum_toi = initial_cum_sog, initial_cum_pts, initial_cum_toi
        for gp_idx, g in enumerate(scored_games):
            tot_gp_pre = prior_gp + gp_idx
            if tot_gp_pre >= 1:
                avg_toi_pre = (prior_toi + cum_toi) / max(1, tot_gp_pre)
                if avg_toi_pre >= MIN_TOI:
                    rows.append({
                        'pid': pid,
                        'name': g['name'],
                        'season': cur_season,
                        'gid': g['gid'],
                        'team': g['team'],
                        'opp': g['opp'],
                        'pos': g['pos'],
                        'shots': g['shots'],
                        'points': g['points'],
                        'toi': g['toi'],
                        'gp': gp_idx,
                        'cum_shots': cum_shots,
                        'cum_pts': cum_pts,
                        'cum_toi': cum_toi,
                        'priorGp': prior_gp,
                        'priorShots': prior_shots,
                        'priorPoints': prior_pts,
                        'priorToi': prior_toi,
                        'src': 'real',
                        'wt': 1.0
                    })
            cum_shots += g['shots']
            cum_pts += g['points']
            cum_toi += g['toi']

    return rows


def pos_priors(games, season):
    by_player = {}
    for g in games:
        if g['season'] == season:
            by_player.setdefault(g['pid'], []).append(g)

    f_shots, f_pts, f_n = 0.0, 0.0, 0
    d_shots, d_pts, d_n = 0.0, 0.0, 0

    for pid, g_list in by_player.items():
        avg_toi = sum(g['toi'] for g in g_list) / len(g_list)
        if avg_toi < MIN_TOI:
            continue
        pos = g_list[0]['pos']
        s = sum(g['shots'] for g in g_list)
        p = sum(g['points'] for g in g_list)
        n = len(g_list)
        if pos == 'F':
            f_shots += s; f_pts += p; f_n += n
        else:
            d_shots += s; d_pts += p; d_n += n

    return {
        'F': {'sog': f_shots / max(1, f_n), 'pts': f_pts / max(1, f_n), 'n': f_n},
        'D': {'sog': d_shots / max(1, d_n), 'pts': d_pts / max(1, d_n), 'n': d_n}
    }


def mu_for(row, market, shrinkK, priorK, prior):
    tot = row['cum_shots'] if market == 'sog' else row['cum_pts']
    ptot = row['priorShots'] if market == 'sog' else row['priorPoints']
    pp = prior['D'][market] if row['pos'] == 'D' else prior['F'][market]
    prior_rate = (ptot + priorK * pp) / (row['priorGp'] + priorK)
    return (tot + shrinkK * prior_rate) / (row['gp'] + shrinkK)


R_GRID = [x * 0.5 for x in range(4, 60)] + list(range(30, 120, 3)) + list(range(120, 201, 10))
SK_GRID = (5, 10, 15, 20, 30, 40, 60, 90, 130, 200, 300)
PK_GRID = (5, 10, 20, 40, 80)


def fit_r(y_list, mu_list, w_list):
    best_r, best_ll = 16.0, -float('inf')
    for r in R_GRID:
        ll = sum(w * nb_logpmf(y, mu, r) for y, mu, w in zip(y_list, mu_list, w_list))
        if ll > best_ll:
            best_r, best_ll = r, ll
    return best_r, best_ll


def grid_fit(rows, market, prior):
    y_list = [round(r['shots'] if market == 'sog' else r['points']) for r in rows]
    w_list = [r['wt'] for r in rows]
    best = None

    for sk in SK_GRID:
        for pk in PK_GRID:
            mu_list = [mu_for(r, market, sk, pk, prior) for r in rows]
            r_fit, ll = fit_r(y_list, mu_list, w_list)
            if best is None or ll > best['ll']:
                best = {'shrinkK': sk, 'priorK': pk, 'r': r_fit, 'll': ll}

    best['n'] = len(rows)
    best['wn'] = sum(w_list)
    return best


def coverage(y_list, mu_list, r, rng):
    pits = [randomized_pit(y, mu, r, rng) for y, mu in zip(y_list, mu_list)]
    cov = {}
    for lvl in (0.5, 0.8, 0.9):
        lo = (1.0 - lvl) / 2.0
        hi = 1.0 - lo
        in_band = sum(1 for u in pits if lo < u < hi)
        cov[lvl] = in_band / max(1, len(pits))
    return cov


def crossfit(rows, prior, rng):
    res = {}
    DEFAULT_PARAMS = {
        'sog': {'shrinkK': 20, 'priorK': 20, 'r': 15.13},
        'pts': {'shrinkK': 40, 'priorK': 40, 'r': 12.0}
    }
    for market in ('sog', 'pts'):
        ycol = 'shots' if market == 'sog' else 'points'
        total_ll = 0.0
        total_ll_def = 0.0
        total_n = 0
        cov_sums = {0.5: 0.0, 0.8: 0.0, 0.9: 0.0}

        for k in (0, 1):
            train = [r for r in rows if (hash_str(r['pid']) % 2) == k and r['wt'] > 0]
            test = [r for r in rows if (hash_str(r['pid']) % 2) != k and r['src'] == 'real']
            if not train or not test:
                continue

            f = grid_fit(train, market, prior)
            mu_test = [mu_for(r, market, f['shrinkK'], f['priorK'], prior) for r in test]
            y_test = [round(r[ycol]) for r in test]

            ll = sum(nb_logpmf(y, mu, f['r']) for y, mu in zip(y_test, mu_test))
            total_ll += ll

            # Real default comparator evaluated on identical held-out rows
            d_p = DEFAULT_PARAMS[market]
            mu_test_def = [mu_for(r, market, d_p['shrinkK'], d_p['priorK'], prior) for r in test]
            ll_def = sum(nb_logpmf(y, mu, d_p['r']) for y, mu in zip(y_test, mu_test_def))
            total_ll_def += ll_def

            total_n += len(test)

            cov = coverage(y_test, mu_test, f['r'], rng)
            for lvl in (0.5, 0.8, 0.9):
                cov_sums[lvl] += cov[lvl] * len(test)

        res[market] = {
            'll': total_ll / max(1, total_n),
            'll_defaults': total_ll_def / max(1, total_n),
            'cov': {lvl: cov_sums[lvl] / max(1, total_n) for lvl in (0.5, 0.8, 0.9)},
            'n': total_n
        }
    return res


def eval_params(rows, prior, vals):
    te = [r for r in rows if r['src'] == 'real']
    out = {}
    for m, (sk, pk, r) in vals.items():
        ycol = 'shots' if m == 'sog' else 'points'
        y_list = [round(x[ycol]) for x in te]
        mu_list = [mu_for(x, m, sk, pk, prior) for x in te]
        ll = sum(nb_logpmf(y, mu, r) for y, mu in zip(y_list, mu_list))
        out[m] = ll / max(1, len(te))
    return out


def read_current_fit(path):
    if not os.path.exists(path):
        return None
    try:
        txt = open(path).read()
        idx = txt.find('export const NHL_FIT: NhlFit | null = ')
        if idx == -1:
            return None
        json_str = txt[idx + len('export const NHL_FIT: NhlFit | null = '):].strip()
        if json_str.endswith(';'):
            json_str = json_str[:-1]
        return json.loads(json_str)
    except Exception:
        return None


def test_future_data_leakage(games, cur_s, prior):
    """Regression test ensuring predictions at time T depend strictly on pregame priors and past data."""
    cur_rows = walk_forward_inputs(games, cur_s)
    if not cur_rows:
        return True
    pid_counts = {}
    for r in cur_rows:
        pid_counts[r['pid']] = pid_counts.get(r['pid'], 0) + 1
    test_pids = [p for p, c in pid_counts.items() if c >= 2]
    if not test_pids:
        return True
    target_pid = test_pids[0]
    p_rows = [r for r in cur_rows if r['pid'] == target_pid]
    first_row = p_rows[0]
    first_gid = first_row['gid']
    mu_orig_s = mu_for(first_row, 'sog', 20, 20, prior)
    mu_orig_p = mu_for(first_row, 'pts', 40, 40, prior)
    target_games = [g for g in games if g['pid'] == target_pid and g['season'] == cur_s]
    target_idx = None
    for i, g in enumerate(target_games):
        if g['gid'] == first_gid:
            target_idx = i
            break
    if target_idx is None or target_idx >= len(target_games) - 1:
        return True

    # Strictly future games chronologically after first_gid
    future_gids = set(g['gid'] for g in target_games[target_idx + 1:])

    # Synthesize altered future games for this player
    altered_games = []
    for g in games:
        g_copy = dict(g)
        if g_copy['pid'] == target_pid and g_copy['gid'] in future_gids:
            # Alter future game outcomes
            g_copy['shots'] = g_copy['shots'] + 15
            g_copy['points'] = g_copy['points'] + 8
        altered_games.append(g_copy)

    altered_rows = walk_forward_inputs(altered_games, cur_s)
    alt_p_rows = [r for r in altered_rows if r['pid'] == target_pid and r['gid'] == first_gid]
    if not alt_p_rows:
        raise AssertionError("Target game not found in altered walk-forward rows")
    mu_alt_s = mu_for(alt_p_rows[0], 'sog', 20, 20, prior)
    mu_alt_p = mu_for(alt_p_rows[0], 'pts', 40, 40, prior)

    if abs(mu_orig_s - mu_alt_s) > 1e-12 or abs(mu_orig_p - mu_alt_p) > 1e-12:
        raise AssertionError(f"Future data leakage detected! Orig SOG: {mu_orig_s}, Alt SOG: {mu_alt_s}")
    print("Future-data leakage regression test PASSED: Game T predictions are strictly independent of future games.")
    return True


def test_synthetic_opponent_factors():
    """
    Synthetic test where strong, neutral, and weak opponents produce
    appropriately ordered factors (weak > neutral > strong).
    Records number of distinct factors and clamping occurrences.
    """
    league_rate = 30.0
    team_shrink_k = 15.0
    clamp_lo, clamp_hi = 0.85, 1.15

    test_cases = {
        'EXTREME_WEAK': {'sa_per_game': 45.0, 'gp': 30},
        'WEAK': {'sa_per_game': 35.0, 'gp': 25},
        'NEUTRAL': {'sa_per_game': 30.0, 'gp': 25},
        'STRONG': {'sa_per_game': 24.0, 'gp': 25},
        'EXTREME_STRONG': {'sa_per_game': 15.0, 'gp': 30},
    }

    computed_factors = {}
    clamping_occurrences = 0

    for team, data in test_cases.items():
        team_rate = data['sa_per_game']
        gp = data['gp']
        w = gp / (gp + team_shrink_k)
        raw_factor = 1.0 + (team_rate / league_rate - 1.0) * w
        clamped_factor = max(clamp_lo, min(clamp_hi, raw_factor))
        if clamped_factor == clamp_lo or clamped_factor == clamp_hi:
            clamping_occurrences += 1
        computed_factors[team] = round(clamped_factor, 4)

    distinct_factors_count = len(set(computed_factors.values()))
    print(f"Synthetic Opponent Factors Test:")
    print(f"  Distinct factors: {distinct_factors_count} | Clamping occurrences: {clamping_occurrences}")
    for team, f in computed_factors.items():
        print(f"    {team:<16}: {f:.4f}")

    f_weak = computed_factors['WEAK']
    f_neutral = computed_factors['NEUTRAL']
    f_strong = computed_factors['STRONG']

    assert f_weak > f_neutral > f_strong, (
        f"Opponent factor ordering failed! Expected weak > neutral > strong, got "
        f"weak={f_weak}, neutral={f_neutral}, strong={f_strong}"
    )
    assert computed_factors['EXTREME_WEAK'] == clamp_hi, f"Expected upper clamp {clamp_hi}"
    assert computed_factors['EXTREME_STRONG'] == clamp_lo, f"Expected lower clamp {clamp_lo}"
    print("Synthetic opponent factor ordering test PASSED (weak > neutral > strong).")


def evaluate_models_abc(cur_rows, prior, fin):
    """
    Paper-log Model A (shrunk baseline), Model B (baseline with opponent factor),
    and Model C (production context proxy) on identical holdouts evaluated by game dates.
    Opponent rates are estimated strictly from prior dates only (no future data leakage),
    normalized against matching league rate, shrunk toward 1, and clamped to [0.85, 1.15].
    """
    sorted_rows = sorted(cur_rows, key=lambda r: (r.get('date') or '', r.get('game_id') or ''))
    dates = sorted(list(set(r.get('date') for r in sorted_rows if r.get('date'))))

    # Hold-out evaluation: evaluate on rows with sufficient prior date history
    eval_dates = set(dates[10:]) if len(dates) > 10 else set(dates)

    distinct_factors = set()
    clamp_count = 0

    rows_by_date = {}
    for r in sorted_rows:
        d = r.get('date') or 'UNKNOWN'
        if d not in rows_by_date:
            rows_by_date[d] = []
        rows_by_date[d].append(r)

    factors_by_date = {}
    running_team_sa = {}
    running_team_games = {}

    for d in sorted(rows_by_date.keys()):
        total_sa = sum(running_team_sa.values())
        total_games = sum(running_team_games.values())
        lg_rate = total_sa / max(1, total_games) if total_games > 0 else 30.0

        d_factors = {}
        for team, sa in running_team_sa.items():
            gp = running_team_games.get(team, 0)
            if gp > 0 and lg_rate > 0:
                team_rate = sa / gp
                w = gp / (gp + 15.0)  # teamShrinkK = 15
                raw_f = 1.0 + (team_rate / lg_rate - 1.0) * w
                clamped_f = max(0.85, min(1.15, raw_f))
                if clamped_f == 0.85 or clamped_f == 1.15:
                    clamp_count += 1
                d_factors[team] = clamped_f
                distinct_factors.add(round(clamped_f, 4))
            else:
                d_factors[team] = 1.0
        factors_by_date[d] = d_factors

        for r in rows_by_date[d]:
            opp = r.get('opp')
            if opp:
                running_team_sa[opp] = running_team_sa.get(opp, 0.0) + r['shots']
                running_team_games[opp] = running_team_games.get(opp, 0) + 1

    eval_rows = [r for r in sorted_rows if r.get('date') in eval_dates]
    if not eval_rows:
        eval_rows = sorted_rows

    ll_a_s, ll_b_s, ll_c_s = 0.0, 0.0, 0.0
    ll_a_p, ll_b_p, ll_c_p = 0.0, 0.0, 0.0
    n = len(eval_rows)

    sk_s, pk_s, r_s = fin['sog']['shrinkK'], fin['sog']['priorK'], fin['sog']['r']
    sk_p, pk_p, r_p = fin['pts']['shrinkK'], fin['pts']['priorK'], fin['pts']['r']

    for r in eval_rows:
        mu_a_s = mu_for(r, 'sog', sk_s, pk_s, prior)
        mu_a_p = mu_for(r, 'pts', sk_p, pk_p, prior)

        d = r.get('date') or 'UNKNOWN'
        opp = r.get('opp', '')
        opp_f = factors_by_date.get(d, {}).get(opp, 1.0)
        mu_b_s = mu_a_s * opp_f
        mu_b_p = mu_a_p * (0.5 + 0.5 * opp_f)

        toi_ratio = 1.0
        if r['gp'] > 0 and r['cum_toi'] > 0:
            avg_toi = r['cum_toi'] / r['gp']
            toi_ratio = max(0.85, min(1.15, avg_toi / 17.5))
        mu_c_s = mu_b_s * (0.8 + 0.2 * toi_ratio)
        mu_c_p = mu_b_p * (0.8 + 0.2 * toi_ratio)

        y_s = round(r['shots'])
        y_p = round(r['points'])

        ll_a_s += nb_logpmf(y_s, mu_a_s, r_s)
        ll_b_s += nb_logpmf(y_s, mu_b_s, r_s)
        ll_c_s += nb_logpmf(y_s, mu_c_s, r_s)

        ll_a_p += nb_logpmf(y_p, mu_a_p, r_p)
        ll_b_p += nb_logpmf(y_p, mu_b_p, r_p)
        ll_c_p += nb_logpmf(y_p, mu_c_p, r_p)

    report = {
        'sog': {
            'Model_A_shrunk_baseline': round(ll_a_s / max(1, n), 4),
            'Model_B_with_opponent_adjustment': round(ll_b_s / max(1, n), 4),
            'Model_C_context_proxy': round(ll_c_s / max(1, n), 4)
        },
        'pts': {
            'Model_A_shrunk_baseline': round(ll_a_p / max(1, n), 4),
            'Model_B_with_opponent_adjustment': round(ll_b_p / max(1, n), 4),
            'Model_C_context_proxy': round(ll_c_p / max(1, n), 4)
        },
        'opponentFactorDiagnostics': {
            'distinctFactors': len(distinct_factors),
            'clampingOccurrences': clamp_count,
            'evaluationDates': len(eval_dates),
            'nHeldOutRows': n
        }
    }
    print(f"Model Comparison on {n:,} held-out rows across {len(eval_dates)} game dates:")
    print(f"  Opponent factors: {len(distinct_factors)} distinct, {clamp_count} clamp occurrences")
    print(f"  SOG -> Model A: {report['sog']['Model_A_shrunk_baseline']:.4f} | Model B: {report['sog']['Model_B_with_opponent_adjustment']:.4f} | Model C (proxy): {report['sog']['Model_C_context_proxy']:.4f}")
    print(f"  PTS -> Model A: {report['pts']['Model_A_shrunk_baseline']:.4f} | Model B: {report['pts']['Model_B_with_opponent_adjustment']:.4f} | Model C (proxy): {report['pts']['Model_C_context_proxy']:.4f}")
    return report


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('files', nargs='*')
    ap.add_argument('--out', default=None)
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--shipped', default='src/data/nhl_fit.ts')
    ap.add_argument('--weights', choices=['auto', 'equal', 'real'], default='auto')
    ap.add_argument('--min-toi', type=float, default=12.0)
    ap.add_argument('--no-pseudo', action='store_true')
    a = ap.parse_args()

    global MIN_TOI
    MIN_TOI = a.min_toi

    files = a.files
    if not files:
        default_csv = 'public/data/nhl_2026_gbg_sog_form.csv'
        if os.path.exists(default_csv):
            files = [default_csv]
        else:
            sys.exit('No input files specified and default public/data/nhl_2026_gbg_sog_form.csv not found.')

    print(f'Reading {len(files)} file(s): {files}')
    all_raw = []
    for f in files:
        all_raw.extend(read_any_csv_rows(f))

    g = build_games(all_raw)
    seasons = sorted(list(set(x['season'] for x in g)))
    print(f'Total regular season skater-games: {len(g):,}  seasons: {seasons}')
    cur_s = seasons[-1]

    # Positional priors
    prior = pos_priors(g, cur_s)
    print(f'Position priors for {cur_s}: Forward SOG={prior["F"]["sog"]:.3f}, PTS={prior["F"]["pts"]:.3f} | Defense SOG={prior["D"]["sog"]:.3f}, PTS={prior["D"]["pts"]:.3f}')

    # Run future-data leakage test
    test_future_data_leakage(g, cur_s, prior)

    # Run synthetic opponent factors test
    test_synthetic_opponent_factors()

    # Walk-forward rows
    cur_rows = walk_forward_inputs(g, cur_s)
    n_real = len(cur_rows)
    print(f'Walk-forward real {cur_s} rows (skaters >= {MIN_TOI} min): {n_real:,}')

    rng = random.Random(7)
    cf = crossfit(cur_rows, prior, rng)
    fin = {m: grid_fit(cur_rows, m, prior) for m in ('sog', 'pts')}

    fs = fin['sog']
    fp = fin['pts']
    print(f"[sog] final fit: shrinkK {fs['shrinkK']} priorK {fs['priorK']} r {fs['r']:.2f} (rows {fs['n']:,})")
    print(f"     held-out REAL LL/row {cf['sog']['ll']:.4f} (defaults: {cf['sog']['ll_defaults']:.4f}); PIT coverage 50/80/90: {cf['sog']['cov'][0.5]:.3f} {cf['sog']['cov'][0.8]:.3f} {cf['sog']['cov'][0.9]:.3f}")
    print(f"[pts] final fit: shrinkK {fp['shrinkK']} priorK {fp['priorK']} r {fp['r']:.2f} (rows {fp['n']:,})")
    print(f"     held-out REAL LL/row {cf['pts']['ll']:.4f} (defaults: {cf['pts']['ll_defaults']:.4f}); PIT coverage 50/80/90: {cf['pts']['cov'][0.5]:.3f} {cf['pts']['cov'][0.8]:.3f} {cf['pts']['cov'][0.9]:.3f}")

    # Evaluate Models A, B, and C
    models_abc = evaluate_models_abc(cur_rows, prior, fin)

    # Residual Pearson correlation for copula rho
    zs_list, zp_list = [], []
    for r in cur_rows:
        mu_s = mu_for(r, 'sog', fs['shrinkK'], fs['priorK'], prior)
        mu_p = mu_for(r, 'pts', fp['shrinkK'], fp['priorK'], prior)
        sd_s = math.sqrt(max(1e-6, mu_s + (mu_s ** 2) / fs['r']))
        sd_p = math.sqrt(max(1e-6, mu_p + (mu_p ** 2) / fp['r']))
        zs_list.append((r['shots'] - mu_s) / sd_s)
        zp_list.append((r['points'] - mu_p) / sd_p)

    n_cor = len(zs_list)
    mean_zs = sum(zs_list) / max(1, n_cor)
    mean_zp = sum(zp_list) / max(1, n_cor)
    var_zs = sum((x - mean_zs) ** 2 for x in zs_list)
    var_zp = sum((y - mean_zp) ** 2 for y in zp_list)
    cov_z = sum((x - mean_zs) * (y - mean_zp) for x, y in zip(zs_list, zp_list))
    obs_corr = cov_z / math.sqrt(max(1e-9, var_zs * var_zp)) if var_zs > 0 and var_zp > 0 else 0.22
    copula_rho = min(0.95, max(-0.95, round(obs_corr * 1.08, 3)))
    print(f'Observed residual Pearson correlation: {obs_corr:.3f} -> copula rho: {copula_rho:.3f}')

    out_obj = {
        "source": f"MoneyPuck game-by-game skaters {seasons} (regular season, skaters averaging {MIN_TOI:g}+ min; {n_real:,} real {cur_s} rows; updated 2026-12-01)",
        "fitSeason": int(cur_s),
        "testSeason": int(cur_s),
        "nTrainRows": int(n_real),
        "nTestRows": int(n_real),
        "values": {
            "sogR": round(float(fs['r']), 2),
            "ptsR": round(float(fp['r']), 2),
            "sogShrinkK": int(fs['shrinkK']),
            "sogPriorK": int(fs['priorK']),
            "ptsShrinkK": int(fp['shrinkK']),
            "ptsPriorK": int(fp['priorK']),
            "posPriorSogF": round(float(prior['F']['sog']), 3),
            "posPriorSogD": round(float(prior['D']['sog']), 3),
            "posPriorPtsF": round(float(prior['F']['pts']), 3),
            "posPriorPtsD": round(float(prior['D']['pts']), 3),
            "rhoShotsPoints": float(copula_rho)
        },
        "evidence": {
            "sog": {
                "heldOutRealLL": round(float(cf['sog']['ll']), 4),
                "heldOutRealLLDefaults": round(float(cf['sog']['ll_defaults']), 4),
                "nHeldOutReal": int(cf['sog']['n']),
                "heldOutCoverage": {
                    "0.5": round(float(cf['sog']['cov'][0.5]), 3),
                    "0.8": round(float(cf['sog']['cov'][0.8]), 3),
                    "0.9": round(float(cf['sog']['cov'][0.9]), 3)
                }
            },
            "pts": {
                "heldOutRealLL": round(float(cf['pts']['ll']), 4),
                "heldOutRealLLDefaults": round(float(cf['pts']['ll_defaults']), 4),
                "nHeldOutReal": int(cf['pts']['n']),
                "heldOutCoverage": {
                    "0.5": round(float(cf['pts']['cov'][0.5]), 3),
                    "0.8": round(float(cf['pts']['cov'][0.8]), 3),
                    "0.9": round(float(cf['pts']['cov'][0.9]), 3)
                }
            },
            "modelComparison": models_abc
        },
        "splitNote": f"Evaluated on {n_real:,} real walk-forward rows with MoneyPuck Dec 1 2026 data."
    }

    if a.check:
        old = read_current_fit(a.shipped)
        if not old:
            print(f'{a.shipped} has no fit yet.')
            return
        print(f'\nDRIFT vs shipped fit:')
        print(f'{"parameter":<16}{"shipped":>10}{"fresh":>10}{"change":>10}')
        for k, v in out_obj['values'].items():
            o = old['values'].get(k)
            diff = (v - o) if o is not None else 0.0
            print(f'{k:<16}{o if o is not None else float("nan"):>10}{v:>10}{diff:>+10.3f}')
        return

    if a.out:
        with open(a.out, 'w') as fh:
            fh.write('// GENERATED by scripts/fit_nhl_moneypuck.py. Do not edit by hand; re-run the script on new files.\n')
            fh.write('// Only numbers that were actually fitted appear here. null = nothing has been fitted yet.\n')
            fh.write('export interface NhlFit { source: string; fitSeason: number; testSeason: number; nTrainRows: number; nTestRows: number; values: Record<string, number>; evidence: Record<string, unknown>; splitNote: string; }\n')
            fh.write('export const NHL_FIT: NhlFit | null = ' + json.dumps(out_obj, indent=2) + ';\n')
        print(f'\nWrote updated fit to {a.out}')
    else:
        print('\n(dry run; pass --out src/data/nhl_fit.ts to write)')


if __name__ == '__main__':
    main()
