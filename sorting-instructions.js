// Local sorting preferences. Only recognized instructions can change a sort.
(() => {
  function parse(prompt) {
    if (typeof prompt !== 'string' || prompt.length > 1000) throw new Error('Use up to 1,000 characters for sorting instructions.');
    function topicRule(topic, project) {
      topic = topic.replace(/^(?:all |my |the )+/i, '').replace(/^tabs (?:about|for|on) /i, '').replace(/ tabs$/i, '').trim();
      project = project.trim().replace(/^["“](.*)["”]$/, '$1').trim();
      if (!words(topic).length || !project || project.length > 100) throw new Error('Give each topic a group name of 1–100 characters.');
      return {topic, project};
    }
    return prompt.split(/[\n;]+/).map(line => line.trim().replace(/[.!]$/, '')).filter(Boolean).flatMap(line => {
      if (/^(?:please )?(?:sort|group)(?: all)?(?: my| the)?(?: tabs)? by (?:web)?site$|^(?:sort|group)(?: tabs)? by domain$/i.test(line)) return {site:true};
      const separate = line.match(/^(?:please )?keep (.+?) and (.+?) separate$/i);
      if (separate) return separate.slice(1).map(topic => {
        const name = topic.replace(/ tabs$/i, '').trim();
        return topicRule(name, name.charAt(0).toUpperCase() + name.slice(1));
      });
      const match = line.match(/^(?:please )?(?:put|group|sort|move) (.+?) (?:in(?:to)?|under|as) (.+)$/i);
      if (!match) throw new Error('Use “Group robotics tabs into Robotics” or “Group by website”. Put each instruction on its own line.');
      return topicRule(match[1], match[2]);
    });
  }

  const documentText = tab => [tab.title, new URL(tab.url).hostname, tab.pageContent?.slice(0, 400)].filter(Boolean).join(' ');
  const words = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  function match(tabs, rules, vectors) {
    const choices = new Map();
    for (const tab of tabs) {
      const text = documentText(tab);
      const tokens = new Set(words(text));
      let best = 0.58;
      let project;
      for (const rule of rules) {
        if (rule.site) {
          project ??= new URL(tab.url).hostname.replace(/^www\./, '');
          continue;
        }
        const terms = words(rule.topic);
        const query = vectors.get(rule.topic);
        const doc = vectors.get(text);
        const exact = terms.length && terms.every(term => tokens.has(term));
        const score = exact ? 1 : query && doc ? query.reduce((sum, value, i) => sum + value * doc[i], 0) : 0;
        if (score > best) {
          project = rule.project;
          best = score;
        }
      }
      if (project) choices.set(tab.id, {tabId:tab.id, project, subject:true, interestSplit:true, reason:'Matched your sorting instructions'});
    }
    return choices;
  }

  const instructions = {parse, documentText, match};
  if (typeof module === 'object' && module.exports) module.exports = instructions;
  else globalThis.SortingInstructions = instructions;
})();
