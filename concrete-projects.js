// A local text-pair verifier gives unfamiliar projects an independent decision.
// The ordinary purpose classifier supplies the first partition and its known labels.
(() => {
  const clusterCutoff = -2;
  const maxSmallWindow = 72;
  const compact = value => String(value || '').replace(/\s+/gu, ' ').trim();
  const normalize = value => compact(value).toLowerCase();
  const key = (a, b) => a < b ? a + ':' + b : b + ':' + a;

  function documentText(row) {
    const title = compact(row.tab.title).replace(/\s*[-–—|]\s*[^\s@]+@.*$/u, '');
    const body = compact(row.tab.pageContent);
    return (row.mail ? body || title : [title, body].filter(Boolean).join('. ')).slice(0, 1000);
  }

  function cosine(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    let value = 0;
    for (let i = 0; i < a.length; i++) value += a[i] * b[i];
    return value;
  }

  function affinity(a, b, usage) {
    const f = cosine(a.vector?.foundation, b.vector?.foundation);
    const e = a.vector?.e5 && b.vector?.e5 ? 4 * (cosine(a.vector.e5, b.vector.e5) - .75) : f;
    const counts = usage?.edges?.[key(a.tab.id, b.tab.id)] || 0;
    const opener = a.tab.openerTabId === b.tab.id || b.tab.openerTabId === a.tab.id;
    return .5 * f + .5 * e + .12 * Math.min(1, counts / 4) + (opener ? .10 : 0);
  }

  // A small learned model compares the same pair with its competing neighbors
  // in this specific window. Its inputs mirror train_context.py.
  const stop = new Set(('and our for are next this that the was been from for has what using new with not then these after ' +
    'before some today where were when they their them one two how any you your would might same have while instead just than can').split(' '));
  function terms(value) {
    const keys = (value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).filter(s => !stop.has(s));
    return new Set(keys.map(s => s.length > 4 && s.endsWith('s') ? s.slice(0,-1) : s));
  }
  function overlap(a,b) {
    let matches = 0;
    for (const term of a) if (b.has(term)) matches++;
    return matches / Math.sqrt(Math.max(1,a.size*b.size));
  }
  function centered(v, mean) {
    if (!v || !mean || v.length !== mean.length) return null;
    const result = Float32Array.from(v,(value,i) => value-mean[i]);
    const norm = Math.hypot(...result) || 1;
    for (let i=0;i<result.length;i++) result[i] /= norm;
    return result;
  }
  function contextScores(rows, usage, weights) {
    if (!weights || rows.some(r => !r.vector?.e5 || !r.vector?.foundation)) return () => 0;
    const width = rows.length;
    const words = rows.map(r => {
      const title = terms(compact(r.tab.title).replace(/\s*[-–—|]\s*[^\s@]+@.*$/u,''));
      const body = terms(compact(r.tab.pageContent).slice(0,1250));
      return {title,body,all:new Set([...title,...body])};
    });
    const views = [];
    for (const [k,prop] of [null,'foundation','e5'].entries()) {
      const raw = rows.map(r => prop ? r.vector[prop] : r.vector);
      for (const v of [raw, raw.map(x => centered(x,weights.centers[k]))]) {
        const matrix = v.map((a,i) => v.map((b,j) => i===j ? -2 : cosine(a,b)));
        const sorted = matrix.map(line => line.slice().sort((a,b) => b-a));
        views.push({matrix,sorted});
      }
    }
    return (i,j) => {
      const switches = Math.min(8,usage?.edges?.[key(rows[i].tab.id,rows[j].tab.id)] || 0);
      const x = [Number(rows[i].mail)+Number(rows[j].mail),Math.log2(width),Math.log1p(switches)];
      for (const {matrix,sorted} of views) {
        const score = matrix[i][j], a=sorted[i], b=sorted[j];
        const l = width === 2 ? 0 : score - (score >= a[0] ? a[1] : a[0]);
        const r = width === 2 ? 0 : score - (score >= b[0] ? b[1] : b[0]);
        const mid = Math.min(width-2,Math.floor((width-1)/2));
        let shared = width === 2 ? score : -2;
        for (let k=0;k<width && width>2;k++) shared = Math.max(shared,Math.min(matrix[i][k],matrix[j][k]));
        x.push(score,Math.min(l,r),Math.max(l,r),score-(a[mid]+b[mid])/2,score-shared);
      }
      const a=words[i], b=words[j];
      x.push(overlap(a.all,b.all),overlap(a.title,b.title),overlap(a.body,b.body),
        Math.max(overlap(a.title,b.body),overlap(a.body,b.title)));
      for (let k=0;k<x.length;k++) x[k]=Math.max(-5,Math.min(5,(x[k]-weights.xmean[k])/weights.xscale[k]));
      let score = weights.a;
      for (let k=0;k<weights.b.length;k++) {
        let hidden=weights.b[k];
        for (let j=0;j<x.length;j++) hidden += x[j]*weights.w[k][j];
        score += weights.v[k]*Math.tanh(hidden);
      }
      return Math.max(-8,Math.min(8,score));
    };
  }

  function requests(rows, usage, nativeMailOnly) {
    const selected = new Map();
    const remember = (a, b) => {
      if (a === b) return;
      const l = rows[a], r = rows[b];
      // A thread is the query when comparing across formats. Within a format,
      // use content ordering to keep an ordinary tab-strip reorder immaterial.
      if (r.mail && !l.mail || r.mail === l.mail && (r.sortKey < l.sortKey ||
          r.sortKey === l.sortKey && r.text < l.text)) [a, b] = [b, a];
      selected.set(key(a,b), [a,b]);
    };
    if (nativeMailOnly) {
      const threads = [];
      for (const [i,mail] of rows.entries()) {
        if (!mail.mail || mail.native || !mail.tab.pageContent) continue;
        const byProject = new Map();
        for (const [j,ref] of rows.entries()) {
          if (ref.mail || !ref.native) continue;
          if (!byProject.has(ref.native)) byProject.set(ref.native,[]);
          byProject.get(ref.native).push({j, score:affinity(mail,ref,usage)});
        }
        const ranked = [...byProject.values()].map(peers => peers.sort((x,y) => y.score-x.score ||
          rows[x.j].sortKey.localeCompare(rows[y.j].sortKey))).sort((x,y) => y[0].score-x[0].score);
        if (!ranked.length) continue;
        const chosen = ranked.slice(0,4);
        const previous = ranked.find(g => rows[g[0].j].native === mail.prior);
        if (previous && !chosen.includes(previous)) chosen.push(previous);
        // Give all plausible native projects one reference before taking a
        // second member of any project. Prioritize informative emails if dozens are open.
        const refs = [...chosen.map(g => g[0]),...chosen.flatMap(g => g[1] ? [g[1]] : [])];
        threads.push({i,refs});
      }
      threads.sort((a,b) => b.refs[0].score-a.refs[0].score || rows[a.i].sortKey.localeCompare(rows[b.i].sortKey));
      const width = Math.max(0,...threads.map(t => t.refs.length));
      for (let rank=0;rank<width;rank++) for (const thread of threads) {
        if (thread.refs[rank]) remember(thread.i,thread.refs[rank].j);
        if (selected.size >= 64) return [...selected.values()];
      }
      return [...selected.values()];
    }
    const broad = rows.length > 14;
    for (let i = 0; i < rows.length; i++) {
      const a = rows[i];
      if (!broad) {
        for (let j = 0; j < i; j++) remember(i, j);
        continue;
      }
      const peers = [];
      for (let j = 0; j < rows.length; j++) {
        if (i === j) continue;
        const b = rows[j];
        const score = affinity(a, b, usage);
        peers.push({j, score, prior:a.prior && a.prior === b.prior});
      }
      peers.sort((a,b) => b.score - a.score || a.j - b.j);
      for (const {j} of peers.slice(0, 3)) remember(i, j);
      for (const {j} of peers.filter(p => p.prior).slice(0, 2)) remember(i, j);
    }
    return [...selected.values()];
  }

  function discountRivals(rows, matrix) {
    const rank = rows.map((_,i) => rows.map((__,j) => i===j ? -Infinity : matrix.get(key(i,j)) ?? -Infinity)
      .sort((a,b) => b-a));
    for (const [pair,score] of matrix) {
      const [i,j] = pair.split(':').map(Number);
      if (!Number.isFinite(rank[i][1]) || !Number.isFinite(rank[j][1])) continue;
      const left = score - (score >= rank[i][0] ? rank[i][1] : rank[i][0]);
      const right = score - (score >= rank[j][0] ? rank[j][1] : rank[j][0]);
      const margin = .65*Math.min(left,right) + .35*Math.max(left,right);
      matrix.set(pair,score+.2*Math.max(-2,Math.min(2,margin)));
    }
  }

  const meanOf = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const fractionOf = (values, test) => values.filter(test).length / values.length;
  const ascendingPair = (a, b) => [Math.min(a, b), Math.max(a, b)];

  function contrastHeadScore(head, features) {
    const scaled = features.map((v, k) => Math.max(-5, Math.min(5, (v-head.mean[k])/head.scale[k])));
    let score = head.a;
    for (const [n, bias] of head.b.entries()) {
      let hidden = bias;
      for (let k = 0; k < scaled.length; k++) hidden += scaled[k] * head.w[n][k];
      score += head.v[n] * Math.tanh(hidden);
    }
    return score;
  }

  function pairBoundary(at, i, j, a, b) {
    const within = Math.min(at(i,j), at(a,b));
    const cross = [at(i,a), at(i,b), at(j,a), at(j,b)];
    const highest = Math.max(...cross);
    const total = cross.reduce((sum,v) => sum+v,0);
    // Two independently supported pairs must disagree across all four comparisons.
    // Calibration uses the weaker within-pair score, the strongest cross score, and their gap.
    return {within, highest, total};
  }

  function specificEvidence(rows, pairs, answers, context, usage) {
    const model = globalThis.LocalProjectContrast;
    const graph = new Map(), peers = rows.map(() => []), grouped = [], supported = [];
    for (const [k,[i,j]] of pairs.entries()) {
      const score = answers[k];
      graph.set(key(i,j), score);
      peers[i].push({other:j, score});
      peers[j].push({other:i, score});
      if (rows[i].prior && rows[i].prior === rows[j].prior) grouped.push(score);
      if (score > -3) supported.push([i,j]);
    }
    for (const neighbors of peers) neighbors.sort((a,b) => b.score-a.score);
    const at = (i,j) => graph.get(key(i,j));
    const strongest = peers.map(neighbors => neighbors[0]?.score ?? -12);
    const source = grouped.length ? grouped : answers;
    const positive = fractionOf(strongest, v => v > 0);
    const weak = fractionOf(source, v => v < -5);
    const upper = strongest.slice().sort((a,b) => a-b)[Math.floor(rows.length*.75)];
    const scope = [...['categoryPeak','categoryCenter','categoryMargin','familiarity'].map(k => meanOf(rows.map(r => r[k]))),
      positive, meanOf(strongest), upper];
    const windowFeatures = [...scope, meanOf(source), fractionOf(source,v => v > -1), weak,
      fractionOf(source,v => v > -1.5)*weak];
    // A broad class can legitimately include different concrete assignments. The learned
    // scope model and multiple directly supported pages must agree before changing that granularity.
    const logit = model && model.scope.b + model.scope.w.reduce((sum,w,i) => sum+w*windowFeatures[i],0);
    const trust = Boolean(model) && 1/(1+Math.exp(-logit)) > .95 && positive >= .45;
    const split = new Set();
    for (let n = 0; n < supported.length; n++) for (let m = 0; m < n; m++) {
      const [i,j] = supported[n], [a,b] = supported[m];
      if (i === a || i === b || j === a || j === b) continue;
      const boundary = pairBoundary(at,i,j,a,b);
      const {within,highest,total} = boundary;
      const oneProposal = rows[i].prior && [j,a,b].every(k => rows[k].prior === rows[i].prior);
      // The two internally supported pairs clear the calibration floor while every
      // cross-pair misses it. A common inferred name cannot establish a shared task.
      const separate = oneProposal && highest < -3 && within-highest > 2;
      const original = within > -1 && highest < 0 && within-highest > 3 && total < -12 &&
        (trust || oneProposal && within > 1 && highest < -2 && total < -17);
      if (!separate && !original) continue;
      for (const left of [i,j]) for (const right of [a,b]) split.add(key(left,right));
    }
    const challenged = new Set();
    for (const [n,[i,j]] of pairs.entries()) {
      const a = rows[i], b = rows[j];
      if (!a.anchor || a.anchor !== b.anchor) continue;
      if (split.has(key(i,j))) { challenged.add(a.anchor); continue; }
      if (!trust || answers[n] >= -2) continue;
      const alternative = (row,excluded) => peers[row].find(p => p.other !== excluded)?.score ?? -10;
      let shared = -12;
      for (const p of peers[i]) {
        const other = at(j,p.other);
        if (p.other !== j && Number.isFinite(other)) shared = Math.max(shared,Math.min(p.score,other));
      }
      const score = answers[n];
      const features = [score, ...ascendingPair(alternative(i,j),alternative(j,i)), shared, score-shared,
        ...scope, context(i,j), ...ascendingPair(a.categoryPeak ?? 0,b.categoryPeak ?? 0),
        ...ascendingPair(a.familiarity,b.familiarity), Number(a.label === b.label), Number(a.category === b.category),
        Number(a.category === a.label)+Number(b.category === b.label), Number(a.mail)+Number(b.mail),
        cosine(a.vector,b.vector), cosine(a.vector?.e5,b.vector?.e5), cosine(a.vector?.foundation,b.vector?.foundation)];
      if (contrastHeadScore(model.member,features) < -2) challenged.add(a.anchor);
    }
    // A coherent broad class can span units of a course. Preserve its shared anchor
    // when independent classifications agree and direct matches connect all members.
    const connectedSubjects = new Set();
    const names = new Set(rows.map(r => r.catalogConsensus).filter(Boolean));
    for (const name of names) {
      const members = rows.flatMap((r,i) => r.catalogConsensus === name ? [i] : []);
      const reached = new Set([members[0]]);
      for (const i of reached) for (const j of members) {
        if (!reached.has(j) && at(i,j) > -2) reached.add(j);
      }
      if (reached.size === members.length) connectedSubjects.add(name);
    }
    for (const [i,row] of rows.entries()) {
      if (!row.anchor || row.native || row.explicit || connectedSubjects.has(row.catalogConsensus)) continue;
      const opposed = trust && rows.some((peer,j) => peer !== row && peer.anchor === row.anchor && at(i,j) < -3);
      if (challenged.has(row.anchor) || opposed) row.anchor = null;
    }
    return {at, split, trust, context, usage};
  }

  function clusters(rows, matrix, cutoff, evidence) {
    const byAnchor = new Map();
    const groups = [];
    for (let i = 0; i < rows.length; i++) {
      const anchor = rows[i].anchor;
      if (!anchor) { groups.push({ids:[i]}); continue; }
      if (!byAnchor.has(anchor)) {
        const group = {anchor,ids:[]};
        groups.push(group);
        byAnchor.set(anchor,group);
      }
      byAnchor.get(anchor).ids.push(i);
    }
    while (groups.length > 1) {
      let best = cutoff, first, second;
      for (let i = 0; i < groups.length; i++) for (let j = 0; j < i; j++) {
        const a = groups[i], b = groups[j];
        if (a.anchor && b.anchor && a.anchor !== b.anchor) continue;
        if (a.ids.some(i => b.ids.some(j => evidence.split.has(key(i,j))))) continue;
        let sum = 0, seen = 0;
        for (const l of a.ids) for (const r of b.ids) {
          const v = matrix.get(key(l,r));
          if (Number.isFinite(v)) { sum += v; seen++; }
        }
        if (!seen) continue;
        // The shortlist omits weaker neighbors in larger windows. Count those
        // as weak negative evidence to prevent a chain of unrelated merges.
        const missing = a.ids.length * b.ids.length - seen;
        const average = (sum + missing * (cutoff - 1)) / (seen + missing);
        // Two established clusters need more cross-group support than a single new tab.
        const value = average - (evidence.mergePenalty ?? 2)*Math.log2(Math.min(a.ids.length,b.ids.length));
        if (value > best) { best = value; first = i; second = j; }
      }
      if (first === undefined) break;
      groups[second].ids.push(...groups[first].ids);
      groups[second].anchor ||= groups[first].anchor;
      groups.splice(first,1);
    }
    return groups;
  }

  function supportedGroups(rows) {
    const byName = new Map();
    for (const row of rows) if (row.prior) {
      if (!byName.has(row.prior)) byName.set(row.prior, []);
      byName.get(row.prior).push(row);
    }
    let supported = 0;
    for (const [name, group] of byName) {
      const matching = group.filter(row => normalize(row.label) === normalize(name));
      const strong = matching.some(row => row.familiarity >= .76);
      const mean = matching.reduce((n,r) => n + r.familiarity, 0) / group.length;
      if (strong && matching.length >= group.length / 2 && mean >= .30) supported += group.length;
      // Two independent confident pages are evidence for a user's broad task
      // (for example, two different units of History). Keep those anchors when
      // checking an uncertain third page or an unrelated project in the window.
      const consensus = group.length >= 3 && matching.length >= group.length*.66 &&
        group.every(r => normalize(r.category) === normalize(name) && r.categoryMargin > .08);
      if (consensus) for (const row of group) {
        row.anchor ||= name;
        row.catalogConsensus = name;
      }
      const reliable = matching.filter(row => row.familiarity >= .65);
      if (reliable.length >= 2) {
        const allSupported = matching.length === group.length && mean >= .72;
        for (const row of allSupported ? group : reliable) row.anchor ||= name;
      }
    }
    return supported / rows.length;
  }

  function mergedPicks(rows, grouping, prior, makeName, reserved) {
    const members = new Set(rows.map(row => row.tab.id));
    const existing = new Set(rows.filter(row => row.native).map(row => row.tab.id));
    const surviving = prior.filter(p => !members.has(p.tabId) || existing.has(p.tabId));
    const names = new Set([...reserved, ...surviving.map(p => p.project)].map(normalize));
    const picks = new Map(prior.map(p => [p.tabId,p]));
    const ranked = grouping.filter(g => g.ids.length > 1).sort((a,b) =>
      Number(Boolean(b.anchor)) - Number(Boolean(a.anchor)) || b.ids.length - a.ids.length ||
      a.ids[0] - b.ids[0]);
    for (const group of ranked) {
      const records = group.ids.map(i => rows[i]);
      const votes = new Map();
      for (const row of records) if (row.prior) votes.set(row.prior,1 + (votes.get(row.prior) || 0));
      const top = [...votes].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
      let name = group.anchor;
      if (!name && top && top[1] > records.length / 2 && !names.has(normalize(top[0]))) name = top[0];
      if (!name) name = makeName(records, names);
      if (!name || names.has(normalize(name)) && !group.anchor) continue;
      names.add(normalize(name));
      for (const row of records) if (!row.native) {
        const pick = picks.get(row.tab.id);
        surviving.push(pick?.project === name ? pick : {tabId:row.tab.id,project:name,subject:true,
          reason:'The local verifier matched the work described in these tabs.'});
      }
    }
    return surviving;
  }

  function recoverPairs(rows, choices, details, makeName, reserved) {
    const used = new Set(choices.map(p => p.tabId));
    const available = r => !r.native && !r.explicit && !used.has(r.tab.id);
    const web = rows.flatMap((r,i) => !r.mail ? [i] : []);
    // A thread and a reference can both have been left out of the first partition.
    // Require direct text support plus a clear lead over its other reference candidates.
    let current = choices;
    const candidates = [];
    for (const [i,mail] of rows.entries()) {
      if (!mail.mail || !available(mail) || !mail.tab.pageContent) continue;
      const ranked = [];
      for (const j of web) {
        const raw = details.at(i,j);
        if (!(raw > -3) || details.split.has(key(i,j))) continue;
        const local = details.context(i,j);
        const logit = referenceLogit(mail,rows[j],raw,local);
        ranked.push({j,score:logit+.25*raw,raw,local});
      }
      ranked.sort((a,b) => b.score-a.score);
      const best = ranked[0];
      if (!best || !available(rows[best.j]) || best.score < 2 || best.local < -.75 ||
          best.score-(ranked[1]?.score ?? -Infinity)<1) continue;
      candidates.push({i,j:best.j,score:best.score});
    }
    candidates.sort((a,b)=>b.score-a.score);
    for (const {i,j} of candidates) {
      if (!available(rows[j])) continue;
      const pair = [rows[i],rows[j]];
      current = mergedPicks(pair,[{ids:[0,1]}],current,makeName,reserved);
      used.add(rows[i].tab.id);
      used.add(rows[j].tab.id);
    }
    return current;
  }

  function recoverMail(rows, choices, details) {
    const weights = globalThis.ConcretePairWeights;
    const head = globalThis.LocalMailGroupWeights;
    if (!head || !weights || rows.length > maxSmallWindow || rows.some(row => !row.vector?.e5 || !row.vector?.foundation)) return choices;
    const chosen = new Map(choices.map(row => [row.tabId,row.project]));
    const pending = rows.filter(row => row.mail && row.tab.pageContent && !row.native && !chosen.has(row.tab.id));
    if (!pending.length) return choices;
    const projects = new Map();
    for (const row of rows) {
      const name = chosen.get(row.tab.id) || row.native;
      if (row.mail || !name) continue;
      if (!projects.has(name)) projects.set(name,[]);
      projects.get(name).push(row);
    }
    if (!projects.size) return choices;
    const views = new Map();
    function representations(row) {
      if (!views.has(row)) {
        const data = [row.vector,row.vector.foundation,row.vector.e5];
        views.set(row,data.flatMap((v,k) => [v,centered(v,weights.centers[k])]));
      }
      return views.get(row);
    }
    const mean = (getter) => rows.reduce((total,row) => total+getter(row),0)/rows.length;
    // Logistic model fitted on broad-activity and specific-project training windows.
    const catalogLogit = -1.579259 - 3.920857*mean(r => r.categoryPeak) + 24.378942*mean(r => r.categoryMargin) -
      9.583824*mean(r => r.categoryCenter) + 10.60876*mean(r => r.familiarity) - .162159*mean(r => Number(r.category===r.label));
    const minScore = 2 * (1-1/(1+Math.exp(-catalogLogit)));
    const accepted = [];
    for (const thread of pending) {
      const queries = representations(thread);
      const summary = [];
      for (const [name,refs] of projects) {
        const pair = refs.map(ref => {
          const columns = representations(ref).map((vector,k) => cosine(queries[k],vector));
          return [...columns,Number(thread.label===ref.label),Number(thread.category===ref.category)];
        });
        const best = pair[0].map((_,k) => Math.max(...pair.map(v => v[k])));
        const avg = pair[0].map((_,k) => pair.reduce((sum,v) => sum+v[k],0)/pair.length);
        summary.push({name,values:[...best,...avg,Math.min(refs.length,4)/4]});
      }
      const ordered = summary.map(({name,values},i) => {
        const other = summary.filter((_,j) => i!==j);
        const margin = values.slice(0,16).map((v,k) => other.length ? v-Math.max(...other.map(o=>o.values[k])) : 0);
        const features = [...values,...margin,Math.log2(summary.length),thread.familiarity,thread.categoryPeak,thread.categoryMargin,thread.categoryCenter];
        const scaled = features.map((v,k) => Math.max(-6,Math.min(6,(v-head.mean[k])/head.scale[k])));
        let score = head.a;
        for (const [j,bias] of head.b.entries()) {
          let activation=bias;
          for (let k=0;k<scaled.length;k++) activation+=scaled[k]*head.w[j][k];
          score+=head.v[j]*Math.tanh(activation);
        }
        if (details) {
          const t = rows.indexOf(thread);
          const refs = projects.get(name).map(r => rows.indexOf(r));
          const checked = refs.map(i => details.at(t,i)).filter(Number.isFinite);
          const only = refs[0];
          const rejected = refs.length === 1 &&
            rejectedReference(thread,rows[only],details.at(t,only),details.usage,details.context(t,only));
          if (rejected || refs.some(i => details.split.has(key(t,i))) ||
              details.trust && checked.length && Math.max(...checked) < -5) score = -Infinity;
          else if (checked.some(raw => raw > -2) && score > -2) score += 2;
        }
        return {name,score};
      }).sort((a,b) => b.score-a.score);
      const candidate=ordered[0];
      if (candidate.score>minScore && candidate.score-(ordered[1]?.score ?? -Infinity)>.8) {
        accepted.push({tabId:thread.tab.id,project:candidate.name,subject:true,reason:'The thread matches the reference pages already grouped for this work.'});
      }
    }
    return accepted.length ? [...choices,...accepted] : choices;
  }

  // Condition the lone-reference decision on category agreement and the three
  // independent semantic views as well as the direct text comparison.
  function referenceLogit(a, b, raw, contextScore) {
    const features = [raw,contextScore,Number(a.label===b.label),Number(a.category===b.category),
      Number(a.category===a.label)+Number(b.category===b.label),cosine(a.vector,b.vector),
      cosine(a.vector?.e5,b.vector?.e5),cosine(a.vector?.foundation,b.vector?.foundation)];
    const head = globalThis.LocalProjectContrast?.reference;
    if (!head) return -Infinity;
    return head.w.reduce((sum,w,i) => sum+w*features[i],head.b);
  }

  // Reject a lone inferred reference only when direct text evidence disagrees
  // and neither observed usage nor independent classification corroborates it.
  function rejectedReference(a, b, raw, usage, contextScore) {
    if (!Number.isFinite(raw) || raw >= -5.75 || a.mail === b.mail ||
        a.native || b.native || a.explicit || b.explicit) return false;
    const switches = usage?.edges?.[key(a.tab.id,b.tab.id)] || 0;
    if (switches >= 2 || a.tab.openerTabId === b.tab.id || b.tab.openerTabId === a.tab.id) return false;
    const shared = overlap(terms(compact(a.tab.pageContent || a.tab.title)), terms(compact(b.tab.pageContent || b.tab.title)));
    const agree = a.label === b.label && a.category === b.category && a.label === a.category;
    const corroborated = referenceLogit(a,b,raw,contextScore) > 0.5;
    if (corroborated) return false;
    if (raw < -7.5 && !(agree && shared > .14 && contextScore > 1)) return true;
    return shared < .14 && !agree && contextScore < .15;
  }

  function threadCutoff(a, b, usage, trust) {
    const observed = (usage?.edges?.[key(a.tab.id,b.tab.id)] || 0) >= 2;
    const broad = a.prior && [a,b].every(r => r.label === a.prior && r.category === a.prior && r.familiarity > .7);
    if (broad && !trust) return -6;
    if (observed) return -4;
    return trust ? -2 : -5;
  }

  function supportedParts(rows, ids, at, usage, trust, exclusions, context) {
    if (ids.length < 2 || ids.length > 8 || ids.some(i => rows[i].native || rows[i].explicit)) return [ids];
    if (ids.length === 2 && rows[ids[0]].mail !== rows[ids[1]].mail) {
      const [i,j] = ids;
      if (!rejectedReference(rows[i],rows[j],at(i,j),usage,context(i,j))) return [ids];
      exclusions?.add(key(i,j));
      return [[i],[j]];
    }

    const mailOnly = ids.every(i => rows[i].mail);
    const parent = new Map(ids.map(i => [i,i]));
    function root(i) {
      while (parent.get(i) !== i) i = parent.get(i);
      return i;
    }
    for (let n=0;n<ids.length;n++) for (let m=0;m<n;m++) {
      const i=ids[n], j=ids[m], score=at(i,j);
      if (!Number.isFinite(score)) return [ids];
      const cutoff = mailOnly ? threadCutoff(rows[i],rows[j],usage,trust) : -2;
      if (score > cutoff) parent.set(root(i),root(j));
    }
    const components = new Map();
    for (const i of ids) {
      const k = root(i);
      if (!components.has(k)) components.set(k,[]);
      components.get(k).push(i);
    }
    let parts = [...components.values()];
    if (parts.length === 1) return [ids];
    if (!mailOnly) {
      const cores = parts.filter(part => part.length >= 2);
      const best = part => Math.max(...part.flatMap((i,n) => part.slice(0,n).map(j => at(i,j))));
      const name = rows[ids[0]].catalogConsensus;
      const consensus = name && ids.every(i => rows[i].catalogConsensus === name);
      const supported = cores.filter(part => best(part) > (consensus ? 1 : -1));
      if (supported.length >= 2) {
        // Keep the original unless each candidate activity has a stronger internal
        // match than every cross-activity comparison. Corroborated subjects need a wider gap.
        const separate = supported.every((left,n) => supported.slice(0,n).every(right => {
          const strongestCross = Math.max(...left.flatMap(i => right.map(j => at(i,j))));
          return Math.min(best(left),best(right))-strongestCross > (consensus ? 4 : 1.25);
        }));
        if (!separate) return [ids];
      } else return [ids];
    }
    if (exclusions) {
      for (let n=0;n<parts.length;n++) for (let m=0;m<n;m++)
        for (const i of parts[n]) for (const j of parts[m]) exclusions.add(key(i,j));
    }
    return parts;
  }

  // A settled compact window needs at most 28 text comparisons, within inferred
  // groups only. Native and explicitly identified projects keep their memberships.
  async function reviewSettled(rows, prior, usage, makeName, reserved, scorer, stats) {
    if (rows.length > 14) return prior;
    const proposed = new Map(prior.map(p => [p.tabId,p.project]));
    const byName = new Map();
    for (const row of rows) {
      const name = proposed.get(row.tab.id) || row.native;
      if (!name) continue;
      if (!byName.has(name)) byName.set(name,[]);
      byName.get(name).push(row);
    }
    const targets = [], candidates = [];
    for (const [name,members] of byName) {
      if (members.length < 2 || members.length > 8 || members.some(r => r.native || r.explicit)) continue;
      if (members.every(r => r.mail) || members.length === 2 && members.some(r => r.mail)) {
        targets.push(members);
        continue;
      }
      if (members.length < 3) continue;
      const affinities = members.flatMap((r,i) => members.slice(0,i).map(s => affinity(r,s,usage)));
      const spread = Math.max(...affinities)-Math.min(...affinities);
      const share = members.length / rows.length;
      const weak = fractionOf(members,r => r.label !== name || r.category !== name || r.familiarity < .65);
      if (share >= .4 || spread > .12 && weak >= .3)
        candidates.push({members, priority:spread+.3*share+.2*weak});
    }
    candidates.sort((a,b) => b.priority-a.priority);
    if (candidates.length) targets.push(candidates[0].members);
    const chosen = [], reviewRows = [], pairs = [];
    for (const members of targets) {
      const local = requests(members,usage,false);
      if (pairs.length + local.length > 28) continue;
      const start = reviewRows.length;
      chosen.push(members.map((_,i) => start+i));
      reviewRows.push(...members);
      for (const [a,b] of local) pairs.push([start+a,start+b]);
    }
    if (!pairs.length) return prior;
    stats.requested = pairs.length;
    delete stats.skipped;
    let answers;
    try { answers = await scorer(reviewRows.map(r => r.text),pairs); }
    catch { stats.fallback = 'unavailable'; return prior; }
    if (!answers || answers.length !== pairs.length || !answers.every(Number.isFinite)) {
      stats.fallback = 'incomplete';
      return prior;
    }
    stats.scored = pairs.length;
    const graph = new Map(pairs.map(([a,b],k) => [key(a,b),answers[k]]));
    const indices = reviewRows.map(r => rows.indexOf(r));
    const windowScore = contextScores(rows,usage,globalThis.ConcretePairWeights);
    const context = (i,j) => windowScore(indices[i],indices[j]);
    const at = (i,j) => graph.get(key(i,j));
    let current = prior;
    for (const ids of chosen) {
      const parts = supportedParts(reviewRows,ids,at,usage,false,null,context);
      if (parts.length < 2) continue;
      const members = ids.map(i => reviewRows[i]);
      const groups = parts.map(part => ({ids:part.map(i => ids.indexOf(i))}));
      current = mergedPicks(members,groups,current,makeName,reserved);
    }
    return current;
  }

  async function review({rows, prior, usage, makeName, reserved}, scorer, stats = {}) {
    Object.assign(stats, {requested:0,scored:0});
    if (!scorer || rows.length < 2) return prior;
    const priorById = new Map(prior.map(p => [p.tabId,p.project]));
    for (const row of rows) {
      row.prior = priorById.get(row.tab.id) || row.native;
      row.text = documentText(row);
      row.sortKey = normalize(row.text);
      row.anchor = row.native ? row.prior : row.explicit;
    }
    const mean = rows.reduce((n,r) => n + r.familiarity,0) / rows.length;
    const support = supportedGroups(rows);
    const calibrated = rows.filter(row => Number.isFinite(row.categoryPeak));
    const average = key => calibrated.reduce((sum,row) => sum+row[key],0)/calibrated.length;
    const corroboration = calibrated.filter(row => row.category === row.label && row.categoryMargin >= .02).length;
    const catalogWindow = calibrated.length > 0 && average('categoryPeak') >= .34 &&
      average('categoryCenter') >= .58 && corroboration >= Math.max(7, calibrated.length*.45);
    if (catalogWindow && !rows.some(row => row.mail)) {
      // Different units of a familiar subject may have little concrete-task similarity.
      // Seven independent votes make this a window-level decision about granularity.
      stats.skipped = 'broad-activities';
      return reviewSettled(rows,prior,usage,makeName,reserved,scorer,stats);
    }

    // All pairs are affordable in a compact window. For larger sets first
    // require stronger evidence that the existing catalog does not fit.
    const unknown = rows.length <= 14 ? mean < .72 && support < .85 : mean < .43 && support < .60;
    const linkedMail = rows.some(r => r.mail && !r.native && r.tab.pageContent) && rows.some(r => r.native && !r.mail);
    const large = rows.length > maxSmallWindow;
    if ((!unknown || large) && !linkedMail) {
      stats.skipped = 'established';
      return reviewSettled(rows,recoverMail(rows,prior),usage,makeName,reserved,scorer,stats);
    }
    const nativeMailOnly = !unknown || large;
    const pairs = requests(rows, usage, nativeMailOnly);
    if (!pairs.length) return prior;
    stats.requested = pairs.length;
    let answer;
    try { answer = await scorer(rows.map(r => r.text), pairs); }
    catch { stats.fallback = 'unavailable'; return prior; }
    if (!answer || answer.length !== pairs.length) { stats.fallback = 'unavailable'; return prior; }
    const strongest = rows.map(() => -12);
    for (const [n,[i,j]] of pairs.entries()) {
      if (!Number.isFinite(answer[n])) continue;
      strongest[i] = Math.max(strongest[i],answer[n]);
      strongest[j] = Math.max(strongest[j],answer[n]);
    }
    const meanBest = strongest.reduce((sum,value) => sum+value,0) / strongest.length;
    // A window of broad courses or activities has confident purpose labels but
    // often lacks an exact concrete-task match for each tab. Both signals matter.
    const broadLogit = 18*(average('categoryPeak')-.32) + 16*(average('categoryCenter')-.565) +
      3*(mean-.35) - .75*(meanBest-.2) - .4;
    const confidence = Number.isFinite(broadLogit) ? 1/(1+Math.exp(-1.65*broadLogit)) : 0;
    const context = nativeMailOnly ? null : contextScores(rows,usage,globalThis.ConcretePairWeights);
    const details = nativeMailOnly ? null : specificEvidence(rows,pairs,answer,context,usage);
    const matrix = new Map();
    for (const [k,[i,j]] of pairs.entries()) {
      const raw = answer[k];
      if (!Number.isFinite(raw)) continue;
      if (nativeMailOnly) { matrix.set(key(i,j),raw); continue; }
      const a = rows[i], b = rows[j];
      const established = a.prior && a.prior === b.prior;
      const crossFormat = a.mail !== b.mail;
      const neighborScore = context(i,j);
      const corroboration = .4*neighborScore + .4*(affinity(a,b,usage)-.42) +
        (established ? 1.1 : 0) + (crossFormat ? 1.1 : 0);
      const concrete = raw + corroboration + (a.mail || b.mail ? 3 : 2.2);
      const agreement = Number(a.label === b.label) + Number(a.category === b.category);
      const broad = .25*(raw+2) + .45*neighborScore + 3.5*(established ? 1 : -1) +
        .8*(agreement-.7) + .8*Number(crossFormat);
      const previous=(1-confidence)*concrete+confidence*broad;
      const skeptical=raw < -4.5 && (details.trust || details.split.has(key(i,j)));
      matrix.set(key(i,j),skeptical ? Math.min(previous,raw + 2.8+.1*neighborScore) : previous);
    }
    stats.scored = matrix.size;
    if (matrix.size !== pairs.length) { stats.fallback = 'incomplete'; return prior; }
    if (nativeMailOnly) {
      // In an established window, verify currently open threads against native
      // project members. All earlier decisions about unrelated pages stand.
      const replacement = new Map();
      const declined = new Set();
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row.mail || row.native || !row.tab.pageContent) continue;
        const byName = new Map();
        for (let j = 0; j < rows.length; j++) {
          const ref = rows[j];
          const score = matrix.get(key(i,j));
          if (!ref.native || ref.mail || !Number.isFinite(score)) continue;
          if (!byName.has(ref.native)) byName.set(ref.native, []);
          byName.get(ref.native).push(score);
        }
        const ranked = [...byName].map(([name, vs]) => {
          vs.sort((a,b) => b-a);
          return [name, (vs[0] + (vs[1] ?? vs[0]))/2];
        }).sort((a,b) => b[1]-a[1]);
        if (row.prior && ranked.some(([name,value]) => name === row.prior && value < clusterCutoff-1)) {
          declined.add(row.tab.id);
        }
        if (ranked.length && ranked[0][1] > clusterCutoff && ranked[0][1] > (ranked[1]?.[1] ?? -Infinity) + .5)
          replacement.set(row.tab.id, {tabId:row.tab.id, project:ranked[0][0],subject:true,
            reason:'The thread and reference pages describe the same work.'});
      }
      return [...prior.filter(p => !replacement.has(p.tabId) && !declined.has(p.tabId)),...replacement.values()];
    }
    discountRivals(rows,matrix);
    const groups = clusters(rows,matrix,0,details).flatMap(group => {
      const ids = group.ids;
      const threads = ids.every(i => rows[i].mail && !rows[i].native && !rows[i].explicit);
      const mailPair = ids.length === 2 && ids.some(i => rows[i].mail);
      if (ids.length < 2 || !(threads || mailPair)) return [group];
      const parts = supportedParts(rows,ids,details.at,usage,details.trust,details.split,context);
      return parts.length === 1 ? [group] : parts.map(ids => ({ids}));
    });
    const placed = recoverMail(rows,mergedPicks(rows,groups,prior,makeName,reserved),details);
    return recoverPairs(rows,placed,details,makeName,reserved);
  }

  // A saved name can be a plausible suggestion for more than one new task.
  // Let only the best-supported partition inherit it. Existing members stay in place.
  function archiveAnchors(groups, open, archives, scorer) {
    const titles = new Map();
    const candidates = [];
    for (const group of groups) {
      if (group.ids.length < 2) continue;
      const counts = new Map();
      for (const i of group.ids) {
        const name = open[i].prior;
        if (archives.has(name)) counts.set(name, (counts.get(name) || 0) + 1);
      }
      for (const [name, votes] of counts) {
        if (votes <= group.ids.length / 2) continue;
        if (!titles.has(name)) titles.set(name, [name, ...archives.get(name).slice(0,16).map(tab => tab.title)]
          .filter(Boolean).map(title => scorer.encode(title).vector));
        const related = group.ids.reduce((sum,i) => sum + Math.max(...titles.get(name)
          .map(vector => cosine(open[i].publicTerms.vector, vector))), 0) / group.ids.length;
        candidates.push({group, name, score:votes / group.ids.length + related});
      }
    }
    const used = new Set();
    for (const {group,name} of candidates.sort((a,b) => b.score-a.score)) {
      if (group.anchor || used.has(name)) continue;
      group.anchor = name;
      used.add(name);
    }
  }

  async function reviewedGroups(rows, scorer, weights, intent, onProgress) {
    const score = scorer.windowScorer(rows);
    const matrix = new Map();
    let adjacent = 0, total = 0;
    for (let i=0; i<rows.length; i++) for (let j=0; j<i; j++) {
      const raw = score(i,j);
      matrix.set(key(i,j),raw);
      const probability = 1 / (1 + Math.exp(-raw));
      total += probability;
      if (i === j + 1) adjacent += probability;
    }
    // Use the compact partition directly when neighboring titles have much
    // stronger support than typical pairs. Prompts and excerpts need the reviewer.
    const gap = adjacent / (rows.length - 1) - total / matrix.size;
    if (weights?.continuity && !intent && !rows.some(row => row.readableExcerpt) && gap > weights.continuity.gap) {
      return clusters(rows, matrix, weights.continuity.cutoff, {split:new Set(), mergePenalty:0});
    }
    const labels = await globalThis.LocalTabCrew.partition(rows, intent, onProgress);
    if (!labels) return null;
    let conflicts = 0;
    for (let i=0; i<rows.length; i++) for (let j=0; j<i; j++) {
      if ((matrix.get(key(i,j)) >= 0) !== (labels[i] === labels[j])) conflicts++;
    }
    const order = weights.order;
    let other;
    if (order && conflicts / matrix.size >= order.conflict) {
      const backwards = await globalThis.LocalTabCrew.partition([...rows].reverse(), intent,
        count => onProgress?.(count, true));
      if (backwards) other = [...backwards].reverse();
    }
    const vote = other ? order.vote : weights.vote;
    const fraction = other ? order.fraction : 0;
    for (let i=0; i<rows.length; i++) for (let j=0; j<i; j++) {
      const first = labels[i] === labels[j] ? 1 : -1;
      const second = other && other[i] === other[j] ? 1 : -1;
      const pair = key(i,j);
      matrix.set(pair, matrix.get(pair) + vote * ((1-fraction)*first + fraction*second));
    }
    return clusters(rows, matrix, other ? order.cutoff : weights.cutoff, {split:new Set(), mergePenalty:0});
  }

  // The public datasets label tasks for titles in a mixed window. Give the existing
  // planner priority when it has a richer page, manual group, or usage signal.
  async function reviewTitles({rows, makeName, reserved, usage}, choices, input, stats = {}) {
    if (rows.length < 2 || rows.length > maxSmallWindow) return choices;
    const scorer = globalThis.PublicTabAffinity;
    const prior = new Map(choices.map(choice => [choice.tabId, choice.project]));
    const generated = new Set(input.subjectGroupIds || []);
    const fixedNames = new Set(reserved);
    const live = new Set((input.groups || []).map(group => group.title));
    const archives = new Map();
    for (const group of [...(input.savedGroups || []), ...(input.collections || []).flatMap(c => c.groups || [])]) {
      if (group.title && !live.has(group.title)) archives.set(group.title, group.tabs || []);
    }
    const locked = new Set([...fixedNames].filter(name => !archives.has(name)));
    const provisional = new Map(archives);
    const linked = new Set(Object.entries(usage?.edges || {}).filter(([,count]) => count >= 2)
      .flatMap(([ids]) => ids.split(':').map(Number)));
    const selected = [];
    for (const row of rows) {
      const {tab, doc} = row;
      const body = input.readableBodies ? input.readableBodies.get(tab.id) :
        (doc.body && normalize(tab.pageContent) !== normalize(tab.title) ? tab.pageContent : null);
      const rich = Boolean(body);
      const vector = input.vectors.get(tab.title)?.foundation;
      const project = prior.get(tab.id);
      if (rich && project) {
        fixedNames.add(project);
        provisional.delete(project);
      }
      if (!vector || row.mail || doc.weakTitle || row.native && !generated.has(tab.groupId) ||
          row.explicit || linked.has(tab.id) || project && locked.has(project) ||
          archives.get(project)?.some(saved => saved.url === tab.url)) {
        if (project) { fixedNames.add(project); locked.add(project); }
        continue;
      }
      selected.push({...row, prior:project || row.native, anchor:row.native, titleVector:vector,
        readableExcerpt:body, multilingualTitle:input.vectors.get(tab.title)?.e5, publicTerms:scorer.encode(tab.title)});
    }
    // Distinguish a tentative suggestion of an archived name from live membership.
    const fresh = selected.filter(row => !locked.has(row.prior));
    // Short-window calibration used titles. If a small window has readable
    // pages, keep the planner's cross-page course and project evidence.
    const shortTitles = fresh.every(row => !row.readableExcerpt) && (rows.length >= 10 || fresh.length === rows.length);
    if (globalThis.LocalTabCrew && fresh.length >= 2 && fresh.length <= 30 && (fresh.length >= 10 || shortTitles) &&
        fresh.every(r => !r.native)) {
      const groups = await reviewedGroups(fresh, scorer, globalThis.WindowReviewWeights,
        input.sortingIntent, stats.onWindowReview);
      if (groups) {
        archiveAnchors(groups, fresh, archives, scorer);
        return mergedPicks(fresh, groups, choices, makeName, [...fixedNames]);
      }
    }
    for (const name of locked) provisional.delete(name);
    const open = selected.filter(row => !fixedNames.has(row.prior) || provisional.has(row.prior) ||
      row.native && generated.has(row.tab.groupId));
    if (open.length < 2) return choices;
    const score = scorer.windowScorer(open);
    const scores = [];
    const matrix = new Map();
    for (let i=0; i<open.length; i++) for (let j=0; j<i; j++) {
      const a = open[i], b = open[j];
      const learned = score(i,j);
      scores.push(learned);
      const agreement = a.prior && a.prior === b.prior && !provisional.has(a.prior) ? 1.6 : 0;
      matrix.set(key(i,j), 2 * learned + agreement);
    }
    const grouping = clusters(open, matrix, 2*scorer.mergeCutoff(open.length, scores), {split:new Set(), mergePenalty:0});
    archiveAnchors(grouping, open, provisional, scorer);
    return mergedPicks(open, grouping, choices, makeName, [...fixedNames]);
  }

  const api = {review, reviewTitles};
  globalThis.LocalConcreteProjects = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
