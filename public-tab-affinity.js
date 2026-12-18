// Apply the quantized word vectors learned from terms appearing in the same tab group.
// The original encoder still provides meaning for terms outside this vocabulary.
(() => {
  const weights = globalThis.PublicTabWeights;
  const indices = new Map(weights.terms.map((word, index) => [word,index]));
  const bytes = Int8Array.from(atob(weights.data), char => char.charCodeAt(0));
  const dim = weights.dim;
  function encode(title, pathOnly = false) {
    const terms = new Set();
    for (const token of String(title || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) {
      if (pathOnly && (token.length < 3 || !/^\p{L}+$/u.test(token))) continue;
      const index = indices.get(token);
      if (index !== undefined) terms.add(index);
    }
    const vector = new Float32Array(dim);
    let mass = 0;
    for (const index of terms) {
      const weight = weights.idf[index];
      mass += weight;
      for (let i = 0; i < dim; i++) vector[i] += bytes[index * dim + i] * weight;
    }
    const norm = Math.hypot(...vector);
    if (norm) for (let i = 0; i < dim; i++) vector[i] /= norm;
    return {terms, vector, mass};
  }

  const axes = Int8Array.from(atob(weights.projection), char => char.charCodeAt(0));
  function project(vector) {
    const out = new Float32Array(weights.axisScales.length);
    for (let i = 0; i < vector.length; i++) {
      const offset = i * out.length;
      for (let j = 0; j < out.length; j++) out[j] += vector[i] * axes[offset+j];
    }
    for (let j = 0; j < out.length; j++) out[j] *= weights.axisScales[j];
    const norm = Math.hypot(...out) || 1;
    return out.map(value => value / norm);
  }

  // A third tab strengthens a pair when it independently matches both pages.
  function context(vectors) {
    if (vectors.some(vector => !vector)) return null;
    const matrix = vectors.map(a => vectors.map(b => {
      let score = 0;
      for (let i = 0; i < a.length; i++) score += a[i] * b[i];
      return score;
    }));
    const means = matrix.map((line,i) => (line.reduce((a,b) => a+b,0)-line[i])/(line.length-1));
    const best = matrix.map((line,i) => Math.max(...line.filter((_,j) => j !== i)));
    return {matrix, means, best};
  }

  function relation(context, i, j) {
    if (!context) return [-2, -2, -2, -2];
    const {matrix, means, best} = context;
    const score = matrix[i][j];
    let support = -2;
    for (let k = 0; k < matrix.length; k++) {
      if (k === i || k === j) continue;
      support = Math.max(support, Math.min(matrix[i][k] - (means[i]+means[k])/2,
        matrix[j][k] - (means[j]+means[k])/2));
    }
    return [score, score-(means[i]+means[j])/2, score-(best[i]+best[j])/2, support];
  }

  function dot(a, b) {
    let result = 0;
    for (let i = 0; i < a.length; i++) result += a[i] * b[i];
    return result;
  }

  function pageEvidence(rows, mini) {
    const pages = rows.map(row => {
      let host = '', path = '';
      try {
        const url = new URL(row.tab?.url);
        host = url.hostname.replace(/^www\./, '');
        path = url.pathname;
      } catch {
        // Python's urlsplit treats a scheme-less address as a relative path.
        path = (row.tab?.url || '').split(/[?#]/, 1)[0];
      }
      return {host, vector:encode(path, true).vector};
    });
    let sum = 0, squares = 0;
    const count = rows.length * (rows.length - 1) / 2;
    for (let i=0; i<rows.length; i++) for (let j=0; j<i; j++) {
      const value = mini.matrix[i][j];
      sum += value;
      squares += value * value;
    }
    const average = sum / count;
    const spread = Math.sqrt(Math.max(0, squares / count - average * average));
    return (i,j) => {
      const a = pages[i], b = pages[j];
      const left = dot(a.vector, rows[j].publicTerms.vector);
      const right = dot(b.vector, rows[i].publicTerms.vector);
      return [Number(Boolean(a.host) && a.host === b.host), dot(a.vector,b.vector),
        Math.min(left,right), Math.max(left,right), average, spread];
    };
  }

  const topics = globalThis.PublicTopicWeights;
  const topicHeads = (topics?.heads || []).map(data => Int8Array.from(atob(data), c => c.charCodeAt(0)));
  const activity = topics?.activity;
  const activityTerms = new Map(activity?.terms.map((word, i) => [word, i]));
  const activityData = activity && Int8Array.from(atob(activity.data), c => c.charCodeAt(0));

  // Mirror activity.py. The same subject can appear in a shop, forum or tutorial.
  function activityScores(row) {
    let host = '', path = '';
    try {
      const raw = row.tab?.url || '';
      const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
      host = url.hostname.replace(/^www\./, '');
      path = url.pathname.toLowerCase().replace(/^\/+|\/+$/g, '');
    } catch { /* Use title evidence alone for a missing address. */ }
    const scores = activity.bias.slice();
    function add(index, value) {
      const offset = index * scores.length;
      for (let k = 0; k < scores.length; k++) scores[k] += activityData[offset + k] * activity.scale * value;
    }
    const used = new Set();
    function term(word, weight) {
      const index = activityTerms.get(word);
      if (index === undefined || used.has(index)) return;
      used.add(index);
      add(index, weight);
    }
    term('host:' + host, 1.5);
    term('section:' + path.split('/')[0], 1.5);
    for (const word of (row.tab?.title || '').toLowerCase().match(/[a-z]{2,}/g) || []) term('title:' + word, .6);
    for (const word of path.match(/[a-z]{2,}/g) || []) term('path:' + word, .6);
    for (const part of host.split('.').slice(0,-1)) {
      for (let size = 3; size <= 5; size++) for (let i = 0; i + size <= part.length; i++) {
        term('gram:' + part.slice(i, i + size), .35);
      }
    }
    row.titleVector.forEach((value, i) => add(activityTerms.size + i, 3 * value));
    const peak = Math.max(...scores);
    const soft = scores.map(x => Math.exp(x - peak));
    const sum = soft.reduce((a,b) => a+b, 0);
    return {best:scores.indexOf(peak), p:soft.map(x => x / sum), norm:Math.hypot(...soft) / sum};
  }

  function activityEvidence(rows) {
    const pages = rows.map(activityScores);
    const totals = activity.bias.map((_,k) => pages.reduce((sum,page) => sum + page.p[k], 0));
    return (i, j) => {
      const a = pages[i], b = pages[j];
      const shared = dot(a.p, b.p);
      const products = a.p.map((p,k) => p * b.p[k]);
      return [shared, shared / (a.norm * b.norm), Number(a.best === b.best),
        Math.min(a.p[b.best], b.p[a.best]), Math.min(a.p[a.best], b.p[b.best]),
        Math.max(a.p[a.best], b.p[b.best]), dot(products,totals), ...products];
    };
  }

  function topicScorer(rows) {
    if (!topics || !topics.strength || rows.some(row => !row.multilingualTitle)) return null;
    const activities = activity && activityEvidence(rows);
    const vectors = rows.map(row => {
      const vector = topics.encoder === "e5" ? row.multilingualTitle : row.titleVector;
      const heads = topicHeads.map(head => {
        const scores = new Float32Array(head.length / vector.length);
        for (let k = 0; k < scores.length; k++) {
          const offset = k * vector.length;
          let total = 0;
          for (let d = 0; d < vector.length; d++) total += vector[d] * head[offset + d];
          scores[k] = total / 127;
        }
        const peak = Math.max(...scores);
        const soft = scores.map(score => Math.exp(14 * (score - peak)));
        const sum = soft.reduce((a, b) => a + b, 0);
        const norm = Math.hypot(...soft);
        return {
          scores, best: scores.indexOf(peak),
          unit: soft.map(v => v / norm), probabilities: soft.map(v => v / sum)
        };
      });
      if (activities) return {heads};
      let domain = '';
      try {
        domain = new URL(row.tab?.url).hostname.replace(/^www\./, '');
      } catch { /* A page without a host gets a zero prior. */ }
      const activity = heads.at(-1).probabilities;
      const prior = Object.hasOwn(topics.domains, domain)
        ? topics.domains[domain] : new Float32Array(activity.length);
      const combined = activity.map((v, k) => v + prior[k]);
      return {heads, prior, combined};
    });
    return (i, j, original, features) => {
      const a = vectors[i], b = vectors[j];
      const values = [original, ...features];
      a.heads.forEach((left, k) => {
        const right = b.heads[k];
        values.push(dot(left.unit, right.unit), Math.min(left.scores[right.best], right.scores[left.best]),
          Number(left.best === right.best));
      });
      if (activities) values.push(...activities(i,j));
      else for (const key of ['prior', 'combined']) {
        values.push(dot(a[key], b[key]), Math.min(Math.max(...a[key]), Math.max(...b[key])));
      }
      return original * (1 - topics.strength) + logOdds(values, topics) * topics.strength;
    };
  }

  // Compare nearby titles on either side of a possible change in subject.
  // The training set includes interleaved and contiguous tasks from both sources.
  function topicChanges(p) {
    const changes = [];
    for (let gap = 1; gap < p.length; gap++) {
      const start = Math.max(0, gap - 3), end = Math.min(p.length, gap + 3);
      let cross = 0, peak = 0, left = 0, right = 0, within = 0, count = 0;
      for (let i = start; i < end; i++) for (let j = i + 1; j < end; j++) {
        const value = p[i][j];
        if (i < gap && j >= gap) {
          cross += value;
          peak = Math.max(peak, value);
          if (i === gap - 1) left += value;
          if (j === gap) right += value;
        } else {
          within += value;
          count++;
        }
      }
      cross /= (gap - start) * (end - gap);
      changes.push([p[gap-1][gap], cross, peak, cross - within / Math.max(1, count),
        Math.min(left / (end - gap), right / (gap - start))]);
    }
    return changes;
  }

  // Use the first pass once per pair. A second classifier can recover weak
  // links between tabs when they independently match many of the same pages.
  function contextualScorer(n, score) {
    const logits = Array.from({length:n}, () => new Float64Array(n));
    const p = Array.from({length:n}, () => new Float64Array(n).fill(1));
    const pairs = n * (n - 1) / 2;
    let sum = 0, squares = 0, mass = 0, adjacent = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const value = score(i,j);
      logits[i][j] = logits[j][i] = value;
      p[i][j] = p[j][i] = 1 / (1 + Math.exp(-value));
      sum += value;
      squares += value * value;
      mass += p[i][j];
      if (j === i + 1) adjacent += p[i][j];
    }
    const mean = sum / pairs;
    const deviation = Math.sqrt(Math.max(0, squares / pairs - mean * mean));
    const continuity = adjacent / (n - 1) - mass / pairs;
    const changes = topicChanges(p);
    const stats = p.map((line,i) => [line.reduce((a,b) => a+b), line.filter(x => x > .8).length,
      line.reduce((s,x) => s + x*(1-x), 0), logits[i].reduce((a,b) => a+b) / n, Math.max(...logits[i])]);
    for (let i = 0; i < n; i++) {
      const weakest = new Array(5).fill(Infinity);
      for (let j = i + 1; j < n; j++) {
        let overlap = 0, total = 0, common = 0, conflict = 0, difference = 0;
        for (let k = 0; k < n; k++) {
          const a = p[i][k], b = p[j][k];
          overlap += Math.min(a,b);
          total += Math.max(a,b);
          if (k === i || k === j) continue;
          common = Math.max(common, Math.min(a,b));
          conflict = Math.max(conflict, Math.abs(a-b));
          difference += Math.abs(a-b);
        }
        const shared = dot(p[i], p[j]);
        const values = [logits[i][j], n, mean, deviation, shared, shared / Math.sqrt(stats[i][0]*stats[j][0]),
          overlap, overlap/total, common, conflict, difference];
        stats[i].forEach((x,k) => values.push(Math.min(x,stats[j][k]), Math.max(x,stats[j][k])));
        changes[j-1].forEach((x,k) => { weakest[k] = Math.min(weakest[k],x); });
        values.push(continuity, ...weakest);
        logits[i][j] = logits[j][i] = logOdds(values, topics.context);
      }
    }
    return (i,j) => logits[i][j];
  }

  function windowScorer(rows) {
    const mini = context(rows.map(row => row.titleVector));
    const adapted = context(rows.map(row => project(row.titleVector)));
    const e5 = context(rows.map(row => row.multilingualTitle));
    const refine = topicScorer(rows);
    const evidence = weights.pageEvidence ? pageEvidence(rows, mini) : () => [];
    const score = (i,j) => {
      const a = rows[i].publicTerms, b = rows[j].publicTerms;
      let shared = 0;
      for (const term of a.terms) if (b.terms.has(term)) shared += weights.idf[term];
      let cosine = 0;
      for (let k = 0; k < dim; k++) cosine += a.vector[k] * b.vector[k];
      const [semantic, relative, gap, support] = relation(mini,i,j);
      const features = [cosine, shared / Math.max(1, a.mass + b.mass - shared),
        semantic, relative, gap, Math.log2(rows.length), support, ...relation(adapted,i,j), ...relation(e5,i,j), ...evidence(i,j)];
      const original = logOdds(features);
      return refine ? refine(i,j,original,features) : original;
    };
    return refine && topics.context && rows.length >= 2 ? contextualScorer(rows.length, score) : score;
  }

  function mergeCutoff(size, scores) {
    const policy = weights.partitionPolicy;
    const mean = scores.reduce((sum, x) => sum+x, 0) / scores.length;
    const deviation = Math.sqrt(scores.reduce((s, x) => s+(x-mean)**2, 0) / scores.length);
    const context = [Math.log2(size), mean, deviation, scores.filter(x => x > 0).length / scores.length];
    const normalized = [1, ...context.map((x,i) => (x-policy.mean[i])/policy.scale[i])];
    const logits = policy.cutoffs.map((_,i) => normalized.reduce((sum,x,j) => sum+x*policy.weights[j][i],0));
    return policy.cutoffs[logits.indexOf(Math.max(...logits))];
  }

  function logOdds(features, model = weights) {
    let result = model.intercept;
    for (const tree of model.trees) {
      let node = tree[0];
      while (node.length > 1) node = tree[features[node[0]] <= node[1] ? node[2] : node[3]];
      result += node[0];
    }
    return result;
  }
  const examples = globalThis.ReviewedTabExamples;
  const prototypes = Object.entries(examples.groups).map(([name, data]) => {
    const values = Int8Array.from(atob(data), char => char.charCodeAt(0));
    const vectors = [];
    for (let offset = 0; offset < values.length; offset += examples.dim) {
      const vector = values.subarray(offset, offset + examples.dim);
      const norm = Math.hypot(...vector) || 1;
      vectors.push(Float32Array.from(vector, value => value / norm));
    }
    return {name,vectors};
  });

  // Require both an explicit project in this window and independent page evidence.
  // A singleton from a different recognized task cannot inherit the anchor's name.
  function reviewExamples(rows, choices, input) {
    const result = new Map(choices.map(choice => [choice.tabId,choice]));
    const ranked = new Map();
    const weakMatches = new Map();
    const confirmed = new Set();
    const votes = new Map();
    const linked = new Set(Object.entries(input.usage?.edges || {})
      .filter(([,count]) => count >= 2).flatMap(([edge]) => edge.split(':').map(Number)));
    const writable = new Set(input.subjectGroupIds || []);
    const protectedNames = new Set([...(input.savedGroups || []),...(input.collections || []),
      ...(input.collections || []).flatMap(collection => collection.groups || []),
      ...(input.groups || []).filter(group => !writable.has(group.id))].map(group => group.title?.toLowerCase()));
    for (const row of rows) {
      if (linked.has(row.id) || row.mail || row.native && !writable.has(row.tab.groupId) || row.doc.weakTitle ||
          result.get(row.id)?.verifiedThreadMove || protectedNames.has(result.get(row.id)?.project.toLowerCase())) continue;
      const vector = row.vector?.foundation;
      if (!vector) continue;
      const weak = new Set();
      let best = -1, second = -1, name;
      for (const group of prototypes) {
        let total = 0, peak = -1;
        for (const example of group.vectors) {
          let score = 0;
          for (let i=0; i<vector.length; i++) score += example[i] * vector[i];
          peak = Math.max(peak, score);
          total += score;
        }
        const score = .6*peak + .4*total/group.vectors.length;
        if (score < examples.cutoff - 2 * examples.margin) weak.add(group.name);
        if (score > best) {
          second = best;
          best = score;
          name = group.name;
        } else second = Math.max(second, score);
      }
      if (best < examples.cutoff || best-second < examples.margin || protectedNames.has(name.toLowerCase())) {
        if (!row.native && !row.explicit && !input.readableBodies?.has(row.id)) weakMatches.set(row.id, weak);
        continue;
      }
      ranked.set(row.id,name);
      votes.set(name,(votes.get(name) || 0)+1);
      const words = new Set(row.tab.title.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
      if (name.toLowerCase().split(' ').every(word => words.has(word)) || row.native === name) confirmed.add(name);
    }
    // A planner name such as a long tab title may later be shortened to the
    // anchor name. Track that alias before filtering contradicting evidence.
    const aliases = new Map();
    for (const [id, name] of ranked) {
      if (!confirmed.has(name) || votes.get(name) < 2) continue;
      for (const alias of [name, result.get(id)?.project]) {
        if (!alias) continue;
        if (!aliases.has(alias)) aliases.set(alias, new Set());
        aliases.get(alias).add(name);
      }
    }
    for (const row of rows) {
      const name = ranked.get(row.id);
      if (!name) {
        // An uncertain title can inherit a longer alias that later shortens
        // to the anchor. Require some support for at least one such project.
        const anchors = aliases.get(result.get(row.id)?.project);
        const weak = weakMatches.get(row.id);
        if (anchors && weak && [...anchors].every(anchor => weak.has(anchor))) result.delete(row.id);
        continue;
      }
      if (confirmed.has(name) && votes.get(name) >= 2) {
        if (row.native !== name) result.set(row.id,{tabId:row.id, project:name, subject:true,
          interestSplit:!!row.native, reason:'These tabs match related examples of the same project.'});
      } else if (row.native && writable.has(row.tab.groupId) && aliases.has(row.native) && row.native !== name) {
        // Only the existing native membership checks may split a sorter-owned group.
        result.set(row.id,{tabId:row.id, project:name, subject:true, interestSplit:true,
          reason:'This page matches a different task from the other tabs in its group.'});
      } else if (aliases.has(result.get(row.id)?.project)) result.delete(row.id);
    }
    return [...result.values()];
  }
  globalThis.PublicTabAffinity = {encode, windowScorer, mergeCutoff, reviewExamples};
})();
