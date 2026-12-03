const assert = require('node:assert/strict');
const test = require('node:test');
const {shorten} = require('../group-titles');

function label(source, tabs) {
  return shorten(source, tabs, new Set([source.toLowerCase()]));
}

test('a repeated chat prompt and a destination search produce the place name', () => {
  for (const place of ['Mount Hood', 'Lake Bled']) {
    const prompt = `We plan to do ${place}`;
    const tabs = [
      {title: prompt, url: 'https://www.perplexity.ai/search/plans'},
      {title: `${place.toLowerCase()} - Google Search`, url: 'https://www.google.com/search?q=travel'},
      {title: prompt, url: 'https://www.perplexity.ai/search/trip'}
    ];
    assert.equal(label(prompt, tabs), place);
    assert.equal(label(prompt, [...tabs].reverse()), place);
  }
});

test('a student portal and Classroom resources have a school label', () => {
  const tabs = [
    {title: 'Home - Classroom', url: 'https://classroom.google.com/u/0/h'},
    {title: 'Resources', url: 'https://school.aeries.net/student/resources'}
  ];
  assert.equal(label('District Student Dashboard', tabs), 'School');
});

test('an actual school project takes precedence over a generic portal label', () => {
  const tabs = [
    {title: 'Wind Tunnel notebook - Google Docs', url: 'https://docs.google.com/document/d/demo'},
    {title: 'Wind Tunnel rubric - Classroom', url: 'https://classroom.google.com/c/demo/a/rubric'}
  ];
  assert.equal(label('District Student Dashboard', tabs), 'Wind Tunnel');
});

test('an uninformative mail and documentation title can use their shared subject in the page text', () => {
  const tabs = [
    {title: 'Re: Next steps - student@example.test - Gmail', url: 'https://mail.google.com/mail/u/0/#inbox/0123',
      pageContent: 'Our dosimetry study compares absorbed dose in two tissue samples.'},
    {title: 'User guide', url: 'https://lab.example.test/reference',
      pageContent: 'Dosimetry measurements for the radiation simulation.'}
  ];
  assert.match(label('Research', tabs), /^(?:clinical |radiation )?dosimetry$/i);
});

test('an unfamiliar project can get its name from the members instead of a site suffix', () => {
  const tabs = [
    {title: 'Tidal Loom prototype - Google Docs'},
    {title: 'Tidal Loom diagrams - Google Slides'},
    {title: 'Shipping receipt - Gmail'}
  ];
  assert.equal(label('Documents', tabs), 'Tidal Loom');
});

test('a recovered project name retains the author’s intentional capitalization', () => {
  const tabs = [
    {title: 'skyFRAME camera calibration - Google Docs'},
    {title: 'skyFRAME lens mount - Onshape'}
  ];
  assert.equal(label('Resources', tabs), 'skyFRAME');
});

test('shared sign-in boilerplate and a single member topic cannot name an unrelated group', () => {
  const shared = 'Sign in to your account to continue. Terms of service. Privacy policy.';
  const tabs = [
    {title: 'Overview', pageContent: `${shared} Orchid cultivation and orchid hybrid registration.`},
    {title: 'Notes', pageContent: `${shared} Deep space astronomy and radio telescopes.`}
  ];
  const name = label('Research', tabs);
  assert.ok(name.trim());
  assert.doesNotMatch(name, /sign|account|continue|terms|service|privacy|policy|orchid|cultivation|hybrid|registration|space|astronomy|radio|telescope/i);
});

test('clear activity, subject, and project labels survive unrelated brand and product names', () => {
  const examples = [
    ['Hackathons', ['Harbor Hacks · Luma', 'Valley AI Hackathon · Luma']],
    ['History', ['Medieval trade routes - Classroom', 'Treaty of Versailles - Google Docs']],
    ['Medical physics', ['Dose calculation in GATE', 'Simulation update - Gmail']],
    ['VEX robotics', ['UHMWPE string - Amazon', 'Winch assembly - Google Docs']],
    ['skyFRAME', ['OV2640 module - Amazon', 'Eyeglass camera mount - Onshape']]
  ];
  for (const [source, headings] of examples) {
    assert.equal(label(source, headings.map(title => ({title}))), source);
  }
});

test('a topic with connecting words keeps its natural name', () => {
  const tabs = [{title:'Isle of the Winds - Google Docs'}, {title:'Isle of the Winds - reading guide'}];
  assert.equal(label('Documents', tabs), 'Isle of the Winds');
  assert.equal(label('Isle of the Winds', tabs), 'Isle of the Winds');
});

test('a school fallback respects names already in use by other groups', () => {
  const tabs = [{title:'Home - Classroom'}, {title:'Student dashboard'}];
  assert.equal(shorten('Student dashboard', tabs, new Set(['school'])), 'School portals');
});

test('a short but unsupported guess gives way to the project named on multiple pages', () => {
  const tabs = [{title:'Rain Garden project - Classroom'}, {title:'Rain Garden rubric - Google Docs'}];
  assert.equal(label('Urban design', tabs), 'Rain Garden');
  assert.equal(label('Urban design', tabs.slice(0, 1)), 'Urban design');
  assert.equal(label('Biology', tabs), 'Biology');
});
