from pathlib import Path
from collections import Counter
import hashlib,json,random,re
D=Path(__file__).parent
digest=lambda b:hashlib.sha256(b).hexdigest()
dump=lambda o:(json.dumps(o,ensure_ascii=False,separators=(',',':'),sort_keys=True)+'\n').encode()
sections=(D/'passages.txt').read_text().strip().split('\n\n')
projects=[]
for part in sections:
 key,*rows=part.splitlines()
 pages=[tuple(row.split('|')) for row in rows]
 assert len(pages)==5 and [r[0] for r in pages[:4]]==['W','W','W','E']
 assert all(len(r)==3 for r in pages) and pages[4][0] in 'SFP'
 projects.append(pages)
distractors=[tuple(row.split('|')) for row in (D/'distractions.txt').read_text().splitlines() if row]
assert len(projects)==32
assert len({(p[1],p[2]) for group in projects for p in group})==32*5
assert not (D/'freeze.json').exists()
windows=[]; shapes=[('web',27),('matched',27),('unmatched',27),('mixed',27)]; seed=765139131
def opaque(kind,record):return digest((kind+str(record)).encode())[:15]
def weburl(tid,tabnum,k):
 return 'https://'+['reading','library','notebook','reference','handout','fieldnotes','desk'][k]+'.example/articles/'+opaque('web',tid)
def is_nonenglish(t):return t in ['P','F','S']
selected_counts=Counter(); usage_counts=Counter()
# Evenly rotate the deliberately close task pairs; the remaining projects are independently drawn.
for fam,amount in shapes:
 for ix in range(amount):
  n=len(windows); rid='fourth-'+format(n+1,'03d'); r=random.Random(seed+n*12289)
  close_duo=(n*7+n//16*3)%16; chosen=[close_duo*2,close_duo*2+1]
  rest=list(set(range(32))-set(chosen))
  chosen+=r.sample(rest,1+(n%3==0))
  r.shuffle(chosen); selected_counts.update(chosen)
  locale='en' if ix%2==0 else 'mixed'
  presented=[]; negrefs=[]; true_mail=[]
  def add(item,topic,mail,origin):presented.append((item,topic,mail,origin))
  for j,t in enumerate(chosen):
   pages=projects[t]; slots=[0,1]
   if locale=='mixed':
    if r.random()<.8:slots=[r.randrange(2),2]
    if r.random()<.24:slots=[0,1,2]
   for i in slots:add(pages[i],t,False,('positive',t,i))
  if fam in ['matched','mixed']:
   selected_mail=r.sample(chosen,min(len(chosen),1+n%3))
   for j,t in enumerate(selected_mail):
    m=4 if locale=='mixed' and (j==0 or r.random()<.72) else 3
    add(projects[t][m],t,True,('positive',t,m))
  if fam in ['unmatched','mixed']:
   # An informative message whose actual task has no open reference.
   missing=[t for t in range(32) if t not in chosen]
   near=[t^1 for t in chosen if t^1 not in chosen]
   t=r.choice(near if near and n%2==0 else missing)
   m=4 if locale=='mixed' else 3
   add(projects[t][m],None,True,('absent',t,m))
   if n%3!=1:
    generic=[(i,x) for i,x in enumerate(distractors[:5]) if x[0]=='E' or (locale=='mixed' and is_nonenglish(x[0]))]
    i,x=r.choice(generic);add(x,None,True,('ambiguous',i))
   if n%3==1:
    candidates=[(i,x) for i,x in enumerate(distractors[5:14],5) if x[0]=='E' or (locale=='mixed' and is_nonenglish(x[0]))]
    i,x=r.choice(candidates);add(x,None,True,('unrelated',i))
  distract=r.sample(list(enumerate(distractors[14:],14)),1+(n%3!=1))
  for i,x in distract:add(x,None,False,('unrelated',i))
  r.shuffle(presented); truth=[]; mail=[]; details=[]; tabs=[]; usage={'edges':{},'recent':{},'visits':{}}
  numeric={k:v for k,v in zip(chosen,r.sample(range(1,100),len(chosen)))}
  for j,((ty,title,body),topic,ismail,origin) in enumerate(presented):
   k=j+1;tid=opaque('thread',origin)
   url='https://mail.google.com/mail/u/0/#inbox/'+tid if ismail else weburl(origin,k,r.randrange(7))
   if ismail and n%6 in [1,3,4,5]:
    title=['Checking in','Re: Quick question','Following up'][r.randrange(3)]
   if ismail:title+=' - team@example.invalid - Gmail'
   tab={'id':k,'windowId':1,'groupId':-1,'url':url,'title':title,'pageContent':body}
   tabs.append(tab);truth.append(None if topic is None else numeric[topic]);mail.append(ismail);details.append(origin[0])
  style=['none','observed','interrupted'][(n+n//27)%3];usage_counts[style]+=1
  if style!='none':
   for i in range(1,len(tabs)+1):
    usage['visits'][str(i)]=r.randint(1,6)
    usage['recent'][str(i)]=round(r.uniform(.20,.96),2)
   def edge(a,b,v):usage['edges'][':'.join(map(str,sorted([a,b])))]=v
   for t in numeric.values():
    group=[i for i,v in enumerate(truth,1) if v==t];r.shuffle(group)
    if r.random()<.72:edge(group[0],group[1],r.randint(1,5))
    if len(group)>2 and r.random()<.33:tabs[group[2]-1]['openerTabId']=group[0]
   if style=='interrupted':
    irrelevant=[i for i,t in enumerate(truth,1) if t is None]; genuine=[i for i,t in enumerate(truth,1) if t is not None]
    noise=r.choice(irrelevant);a,b=r.sample(genuine,2)
    edge(noise,a,r.randint(2,4));edge(noise,b,1)
  assert max(Counter(t for t in truth if t is not None).values())>=2
  windows.append({'id':rid,'family':fam,'language':locale,'usageStyle':style,'input':{'tabs':tabs,'groups':[],'usage':usage},'truth':truth,'mail':mail,'roles':details})
assert min(selected_counts.values())>=4
assert len({digest(dump(sorted([t['title']+'|'+t['pageContent'] for t in w['input']['tabs']]))) for w in windows})==len(windows)
raw=dump(windows);(D/'cases.json').write_bytes(raw)
manifest={'cases_sha256':digest(raw),'files':{p.name:digest(p.read_bytes()) for p in [D/'passages.txt',D/'distractions.txt',Path(__file__)]},'windows':len(windows),'family_counts':dict(Counter(w['family'] for w in windows)),'designed_subsets':dict(Counter(w['language'] for w in windows)),'activity':dict(usage_counts),'authored_task_identities':len(projects),'authored_positive_web':len(projects)*3,'authored_positive_threads':len(projects)*2,'authored_extra_web':8,'authored_extra_threads':14,'unique_input_appearances':len({(t['title'],t['pageContent']) for w in windows for t in w['input']['tabs']}),'tab_appearances':sum(len(w['truth']) for w in windows),'by_role':dict(Counter(role for w in windows for role in w['roles'])),'languages':['English','French','Portuguese','Spanish'],'generator_seed':seed}
(D/'freeze.json').write_bytes(dump(manifest));print(dump(manifest).decode())
