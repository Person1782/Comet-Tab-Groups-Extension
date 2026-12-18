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
      } catch { /* A missing URL has no path or host evidence. */ }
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

  function topicScorer(rows) {
    if (!topics || !topics.strength || rows.some(row => !row.multilingualTitle)) return null;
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
      for (const key of ['prior', 'combined']) {
        values.push(dot(a[key], b[key]), Math.min(Math.max(...a[key]), Math.max(...b[key])));
      }
      return original * (1 - topics.strength) + logOdds(values, topics) * topics.strength;
    };
  }

  function windowScorer(rows) {
    const mini = context(rows.map(row => row.titleVector));
    const adapted = context(rows.map(row => project(row.titleVector)));
    const e5 = context(rows.map(row => row.multilingualTitle));
    const refine = topicScorer(rows);
    const evidence = weights.pageEvidence ? pageEvidence(rows, mini) : () => [];
    return (i,j) => {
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
        if (score > best) {
          second = best;
          best = score;
          name = group.name;
        } else second = Math.max(second, score);
      }
      if (best < examples.cutoff || best-second < examples.margin || protectedNames.has(name.toLowerCase())) continue;
      ranked.set(row.id,name);
      votes.set(name,(votes.get(name) || 0)+1);
      const words = new Set(row.tab.title.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
      if (name.toLowerCase().split(' ').every(word => words.has(word)) || row.native === name) confirmed.add(name);
    }
    // A planner name such as a long tab title may later be shortened to the
    // anchor name. Track that alias before filtering contradicting evidence.
    const aliases = new Set();
    for (const [id, name] of ranked) {
      if (!confirmed.has(name) || votes.get(name) < 2) continue;
      aliases.add(name);
      const original = result.get(id)?.project;
      if (original) aliases.add(original);
    }
    for (const row of rows) {
      const name = ranked.get(row.id);
      if (!name) continue;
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
