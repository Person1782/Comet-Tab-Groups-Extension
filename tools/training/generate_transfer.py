"""Generate new general windows, Gmail thread cases and held-out partitions from invented text."""
import hashlib
import json
import random
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path

from corpus_catalog import SCENARIOS
from generate_versions import CONFUSERS, DISPLAY, ROOT, STATES, digest_ids, key, purpose, read, simulate, write
from transfer_catalog import ROWS, TECH, TRANSLATIONS

OUT = ROOT / 'transfer'
SPLITS = ['train','validation','test']
COUNTS = [(10000,2000),(1000,200),(1000,200)]
MEDICAL = ['medical-physics','clinic-scheduling','medical-billing','imaging','oncology-literature',
           'radiation-monitoring','clinic-admin','personal-wellbeing']
CARDS = {}
for row in ROWS.splitlines():
    k,name,area,en,foreign=row.split('|')
    CARDS[k]=(name,area,en.split(';'),foreign.split(';'))
LABELS = dict(DISPLAY, **{k:row[0] for k,row in CARDS.items()})
INVENTORY = defaultdict(lambda:[[],[],[]])
for row in SCENARIOS.splitlines():
    k,_,_,*terms=row.split('|')
    for s,phrases in enumerate(terms):
        INVENTORY[purpose(k)][s].extend(phrases.split(';'))

SUBJECTS = [
 ['Following up','Re: Quick question','Fwd: The revised notes','Can we check this?','A question from yesterday','For our next meeting','Quick update','Re: The file','Notes for Friday','One more detail'],
 ['A note after our call','Re: Next week','A small correction','Following our conversation','Re: Checking the attachment','Thoughts on this?','Before we meet','Review requested'],
 ['About the document','Re: Our discussion','Quick clarification','Re: A follow-up','Could you take a look?','Fwd: This week','Still open','Something to check']]
PREFIX = [['Thanks for taking a look.','A quick update from our end.','Following our conversation,','Before we meet,','I went back through the notes.','One thing we should check.'],
          ['After the call,','Here is my follow-up.','I have been looking at the attachment.','For our review,','I wanted to clarify the next step.'],
          ['Just checking in.','We talked about this on Monday.','Here is the point I meant.','I would appreciate a second look.','This came up again today.']]
CLOSE = [['What do you think?','Can you share the revision?','Let me know what you find.','The attachment is in the thread.'],
         ['Could we review this together?','The previous version is attached.','I can send the related notes.'],
         ['Would that fit the plan?','I have included the earlier notes.','Can we compare our versions?']]
MAIL_ACCOUNTS = [['studio','campus','projects','workshop'],['reading','office','weekly','labdesk'],['team','home','desk','cohort']]
WEB_TYPES = [('docs.google.com','notes'),('notion.so','notes'),('github.com','reference'),('readthedocs.io','reference'),('wikipedia.org','reference'),('drive.google.com','notes')]
GENERIC_TITLE = [['Notes from the meeting','Reference guide','Comparison notebook','Working draft','Project outline'],
                 ['The working copy','Revised reference','Review notes','Shared outline'],
                 ['Untitled document','Guide and examples','Discussion notes','Draft workspace']]
PAGES = [['Revision notes.','Reference material.','Draft documentation.'],['Reader notes.','Working notes.','A guide to the reference material.'],['Technical notes.','First draft.','Documentation and examples.']]


def canon(text):
    return ' '.join(text.casefold().split())


def document_rows():
    docs = []
    seen = set()
    for original in read(ROOT/'documents.jsonl.gz'):
        if original['split'] not in SPLITS or not original['projectId'] or canon(original['text']) in seen: continue
        s = dict(original)
        s['url']='https://'+s['host']+'/view/'+s['id']
        s['projectId']=purpose(s['projectId'])
        seen.add(canon(s['text']))
        docs.append(s)
    for si,split in enumerate(SPLITS):
        rng = random.Random(35122+si)
        for project in sorted(LABELS):
            phrases = CARDS[project][2][si*2:si*2+2] if project in CARDS else INVENTORY[project][si]
            translated = (CARDS[project][3][si] if project in CARDS else TRANSLATIONS.get(project,['','',''])[si])
            anchors = TECH.get(project,[[],[],[]])[si] or phrases
            for role,limit in [('email',[64,20,20][si]),('reference',[48,20,20][si] if project in CARDS else 0)]:
                accepted = 0
                while accepted < limit:
                    topic, detail = rng.choice(phrases),rng.choice(anchors)
                    other = rng.choice(phrases)
                    if project in CARDS:
                        action = rng.choice(['Could we ','We should ','I would like to ','We still need to '])+topic+'?'
                    else:
                        action = rng.choice(['We have been looking at ','I need the material about ','I was reviewing ','We are working on '])+topic+'.'
                    identifier = 'x'+str(len(docs)).zfill(6)
                    if role=='email':
                        # Most Gmail titles contain very little topic information. The visible
                        # active message has the actionable intent, sometimes in another language.
                        account = rng.choice(MAIL_ACCOUNTS[si])+'@example.invalid'
                        subject=rng.choice(SUBJECTS[si]) if rng.random()<.72 else rng.choice(['Re: ','Fwd: ',''])+detail
                        title=rng.choice([subject+' - '+account+' - Gmail',subject+' - Gmail',subject+' – '+account+' – Gmail'])
                        multilingual=bool(translated and rng.random()<.45)
                        if multilingual:
                            detail_text=translated if rng.random()<.62 else translated+' '+action
                        else:
                            detail_text=action
                        body=' '.join([rng.choice(PREFIX[si]),detail_text, rng.choice(CLOSE[si])])
                        if rng.random()<.36:
                            body+=' '+rng.choice(['Earlier message: ','Reference: ','Attachment: '])+detail+'.'
                        host='mail.google.com'
                        # The thread ID is synthetic, unique and unrelated to its purpose.
                        token=hashlib.sha256(identifier.encode()).hexdigest()[:16]
                        url=f'https://{host}/mail/u/{rng.randrange(3)}/#inbox/{token}'
                        attrs={'mailView':'thread','subject':subject,'multilingual':multilingual}
                    else:
                        host,page_type=rng.choice(WEB_TYPES)
                        title = detail.title() if rng.random()<.70 else rng.choice(GENERIC_TITLE[si])
                        body = ' '.join([rng.choice(PAGES[si]),rng.choice(['The objective is to ','This page explains how to '])+topic+'.',
                                         rng.choice(['See also: ','Related note: ','Additional reference: '])+other+'.'])
                        url='https://'+host+'/reference/'+identifier
                        attrs={'multilingual':False}
                    text=title[:210]+'. '+body[:1250]
                    if canon(text) in seen: continue
                    seen.add(canon(text))
                    docs.append(dict(id=identifier,split=split,projectId=project,category=CARDS[project][1] if project in CARDS else 'correspondence',
                                     pageType=role,host=host,url=url,title=title,body=body,text=text,**attrs))
                    accepted+=1
        for i in range(36):
            identifier='x'+str(len(docs)).zfill(6)
            folder=['inbox','starred','sent','search'][i%4]
            account=MAIL_ACCOUNTS[si][i%4]+'@example.invalid'
            title=f'{folder.capitalize()} ({21+si*53+i}) - {account} - Gmail'
            body=rng.choice(['Inbox Starred Snoozed Sent Drafts','Primary Promotions Social Updates','Mail folders and message list'])+' '+str(i+si*100)+' unread conversations.'
            url=f'https://mail.google.com/mail/u/{i%3}/#'+(folder if folder!='search' else 'search/has%3Aattachment')
            docs.append(dict(id=identifier,split=split,projectId=None,category='mailbox',pageType='mailbox',mailView='list',host='mail.google.com',url=url,title=title,body=body,text=title+'. '+body))
    return docs


def windows(docs):
    output, pairs = [],[]
    byid = {d['id']:d for d in docs}
    taken={key(p['a'],p['b']) for file in ['pairs','versions-pairs'] for p in read(ROOT/(file+'.jsonl.gz'))}
    mixes={tuple(sorted(g['purpose'] for g in v['groups'])) for v in read(ROOT/'versions.jsonl.gz')}
    signatures={v['signature'] for v in read(ROOT/'versions.jsonl.gz')}
    projects=sorted(LABELS)
    for si,split in enumerate(SPLITS):
        rng=random.Random(89177+si)
        pools=defaultdict(lambda:defaultdict(list))
        for d in docs:
            if d['split']==split:
                pools[d['projectId']][d['pageType'] if d['pageType'] in ('email','mailbox') else 'web'].append(d['id'])
        for family, size in zip(['general','email'],COUNTS[si]):
            n=0
            while n<size:
                # Rotate the anchor across all known purposes and frequently stage
                # medical research beside same-institution administrative mail.
                if family=='email' and n%4==0:
                    roles=['medical-physics',rng.choice(MEDICAL[1:])]
                else:
                    first=projects[n%len(projects)]
                    related = MEDICAL if first in MEDICAL else sorted({k for g in CONFUSERS if first in g for k in g})
                    roles=[first,rng.choice([x for x in (related or projects) if x!=first])]
                num=rng.choice([4,5,5,6])
                roles+=rng.sample([p for p in projects if p not in roles],num-len(roles))
                combo=tuple(sorted(roles))
                if combo in mixes: continue
                groups={}
                for p in roles:
                    if family=='email':
                        group=rng.sample(pools[p]['email'],rng.choice([1,1,2]))+rng.sample(pools[p]['web'],rng.choice([1,2]))
                    else:
                        group=rng.sample(pools[p]['web'],rng.choice([2,3,3,4]))
                    groups[p]=group
                loose=rng.sample([p for p in projects if p not in roles],rng.choice([1,2]))
                distractors=[rng.choice(pools[p]['web']) for p in loose]
                if family=='email':
                    distractors.append(rng.choice(pools[None]['mailbox']))
                tabs=[d for g in groups.values() for d in g]+distractors
                sig=digest_ids(tabs)
                if sig in signatures:continue
                owner={d:p for p,ds in groups.items() for d in ds}
                positive=defaultdict(list)
                negative=[]
                for x,y in combinations(tabs,2):
                    e=key(x,y)
                    if e in taken:continue
                    if owner.get(x) and owner.get(x)==owner.get(y): positive[owner[x]].append(e)
                    else: negative.append(e)
                if any(not positive[p] for p in roles) or sum(map(len,positive.values()))<6:continue
                chosen=[]
                def pop(pool,pred):
                    pref=[ab for ab in pool if pred(*ab)]
                    if not pref:return None
                    e=rng.choice(pref);pool.remove(e);return e
                for p in roles:
                    pair=pop(positive[p],lambda x,y: (byid[x]['pageType']=='email')!=(byid[y]['pageType']=='email')) or pop(positive[p],lambda x,y:byid[x]['host']!=byid[y]['host']) or positive[p].pop()
                    chosen.append((pair,1,'email_to_reference' if any(byid[x]['pageType']=='email' for x in pair) else 'shared_purpose'))
                remain=[ab for ps in positive.values() for ab in ps]
                chosen += [(ab,1,'shared_purpose') for ab in rng.sample(remain,6-len(chosen))]
                for kind,test in [
                    ('same_mailbox_different_thread',lambda x,y:byid[x]['pageType']==byid[y]['pageType']=='email'),
                    ('mailbox_folder',lambda x,y:'mailbox' in (byid[x]['pageType'],byid[y]['pageType'])),
                    ('neighboring_projects',lambda x,y:{owner.get(x),owner.get(y)}==set(roles[:2])),
                    ('same_host',lambda x,y:byid[x]['host']==byid[y]['host']),
                    ('different_sites',lambda x,y:byid[x]['host']!=byid[y]['host']),
                    ('distractor',lambda x,y:x in distractors or y in distractors)]:
                    pair=pop(negative,test)
                    if pair is None:pair=pop(negative,lambda *_:True);kind='different_purpose'
                    if pair is None:break
                    chosen.append((pair,0,kind))
                if len(chosen)!=12:continue
                rng.shuffle(tabs)
                state=rng.choice(STATES)
                activity,links=simulate(tabs,groups,distractors,[],state,rng)
                vid=f'transfer-{family}-{split}-{n+1:05d}'
                output.append(dict(versionId=vid,signature=sig,split=split,family=family,tabs=tabs,state=state,
                                   groups=[{'purpose':p,'label':LABELS[p],'tabs':ds} for p,ds in groups.items()],
                                   distractors=distractors,contextual=[],activity=activity))
                for ab,label,kind in chosen:
                    taken.add(ab)
                    pairs.append(dict(versionId=vid,split=split,family=family,a=ab[0],b=ab[1],label=label,kind=kind,usage=links.get(ab,{'switches':0,'opener':False})))
                mixes.add(combo);signatures.add(sig);n+=1
            print(f'{split} {family} completed {n}',flush=True)
    return output,pairs


def main():
    OUT.mkdir(exist_ok=True)
    docs=document_rows()
    hashes={'documents':write(OUT/'documents.jsonl.gz',docs)}
    print('Document bank ready',len(docs),flush=True)
    vs,ps=windows(docs)
    for file,rows in [('versions',vs),('versions-pairs',ps)]:
        hashes[file]=write(OUT/(file+'.jsonl.gz'),rows)
    counts={name:{k:dict(Counter(x['family'] for x in rows if x['split']==name)) for k,rows in [('windows',vs),('pairs',ps)]} for name in SPLITS}
    (OUT/'counts.json').write_text(json.dumps({'counts':counts,'uncompressed_sha256':hashes,'labels':LABELS,'new_purpose_count':len(CARDS)},indent=2)+'\n')
    print(counts,flush=True)

if __name__=='__main__':
    main()
