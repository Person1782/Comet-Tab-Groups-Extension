"""Synthetic, manually written cross-site cases held out of selection and training."""
import json
from pathlib import Path
from generate_transfer import LABELS, OUT

# Each line is a separately authored thread or visible page. Neither source URLs
# nor correspondence refer to a real account. A dash denotes a gold singleton.
CASES = [
"""medical-physics|email|About the next figures|I'm preparing our radiation therapy simulation discussion. Could you send the example where the software records the energy deposited at different depths? I want to put its output beside the measurement.
medical-physics|reference|OpenGATE documentation|DoseActor. Scoring quantities in a voxelized volume during a Geant4 transport calculation. Outputs include deposited energy and the corresponding absorbed dose map.
medical-physics|notes|Curves for the meeting|The virtual beam profile still looks wider than our measurement in the water tank. Check the phantom position used for the particle run.
medical-billing|email|Re: About the next figures|My insurance summary shows I owe the entire amount for the radiation oncology visit. Could the billing desk check whether the claim was processed twice?
medical-billing|reference|Statement of benefits|Review an itemized charge, compare the insurer payment with the provider balance and submit a billing question.
clinic-scheduling|email|Quick change|¿Podrían cambiar la hora de mi cita en oncología? La consulta del martes coincide con el horario del trabajo.
clinic-scheduling|notes|Reception calendar|Friday return visits. Confirm the outpatient appointment time with the patient before changing the booking.
-|mailbox|Inbox (17) - Gmail|Compose. Primary. Promotions. Social. Starred. Snoozed. Sent. Drafts.""",
"""imaging|email|Re: Outline|Le second lecteur a dessiné une autre limite sur l'IRM. Pourriez-vous vérifier la région annotée avant notre comparaison des segmentations ?
imaging|reference|Reader concordance notebook|Compare two sets of diagnostic MRI anatomy contours and calculate the inter-reader overlap.
oncology-literature|email|For the review|I have finished screening those papers. Are we recording how survivors said they felt a year later or only the number still alive at follow-up?
oncology-literature|reference|Extraction sheet|Cancer trial publications to screen for long-term quality of life, patient-reported measures and survival endpoints.
personal-wellbeing|email|Private follow-up|I am writing about how exhausted I feel when I get home lately. Could my own doctor look over my sleep notes before we talk?
personal-wellbeing|notes|My notes this week|Personal diary of my energy levels and sleep. Things to ask my care team at my next visit.
-|mailbox|Search results - Gmail|All mail. Starred messages. Search results. More conversations.""",
"""vex-robot|email|Fwd: Supply list|That spool of UHMWPE cord is for our competition robot. We need it for the lift and should put it in the team order.
vex-robot|reference|Lift assembly log|Check the routing on the VEX robot string lift. The arm kept snagging the last time we practiced.
conrad-optics|email|Fwd: Supply list|The OV2640 is the little camera we picked for the glasses prototype. Can you add that module to the Conrad team's parts list?
conrad-optics|reference|Optical enclosure notes|The wearable gaze tracker needs a camera mount on the frame and a cable route to the controller.
photography|email|Re: Camera order|For the portrait session I need a spare lens hood, a neutral background and a light stand. Can you hold off on ordering until I check the studio?
photography|reference|Studio inventory|Portrait lighting and camera lens checklist for our weekend photo shoot.
-|mailbox|Sent Mail - Gmail|Mail. Categories. Drafts. Starred. Sent conversations.""",
"""hackathons|email|Do we still have a spot?|A equipe ainda pode entrar na maratona de programação? Queremos montar um protótipo durante o fim de semana e apresentar no domingo.
hackathons|reference|Event registration|An overnight student coding competition with a project showcase. Registration and team rules for the weekend build.
clinic-admin|email|Can you take the desk?|Our usual volunteer will be off Wednesday. Who can cover the cancer center reception desk and hand over the visitor passes?
clinic-admin|notes|Front desk handoff|Reception coverage and temporary staff badges for the outpatient welcome desk.
radiation-monitoring|email|Badge return|A reminder to all staff to turn in your personal dosimeter. The safety office is closing its employee exposure records for the quarter.
radiation-monitoring|reference|Occupational safety log|Record personal radiation monitor exchanges and employee exposure totals for the reporting period.
-|notes|Unsorted receipts|Receipts for the school bake sale. The treasurer has the envelope.""",
]


def challenge():
    docs=[];windows=[]
    for i,text in enumerate(CASES):
        tabs=[];groups={};loose=[]
        for j,line in enumerate(text.splitlines()):
            purpose,role,title,body=line.split('|')
            id=f'hand-{i+1}-{j+1}';tabs.append(id)
            host={'email':'mail.google.com','mailbox':'mail.google.com','reference':'reference.example','notes':'docs.google.com'}[role]
            if title=='OpenGATE documentation':host='opengate.readthedocs.io'
            attrs={}
            if role=='email':
                attrs={'subject':title,'mailView':'thread'}
                title+=' - team@example.invalid - Gmail'
                url=f'https://{host}/mail/u/0/#inbox/1a25a9078bb2{i:02x}{j:02x}'
            elif role=='mailbox':
                attrs={'mailView':'list'};url='https://mail.google.com/mail/u/0/#inbox'
            else:url=f'https://{host}/reference/{id}'
            docs.append(dict(id=id,title=title,body=body,text=title+'. '+body,url=url,host=host,pageType=role,
                             split='challenge',projectId=None if purpose=='-' else purpose,**attrs))
            if purpose=='-':loose.append(id)
            else:groups.setdefault(purpose,[]).append(id)
        windows.append(dict(versionId=f'hand-{i+1}',split='challenge',family='email',tabs=tabs,
                            groups=[{'purpose':k,'label':LABELS[k],'tabs':v} for k,v in groups.items()],distractors=loose,contextual=[],
                            activity={'visits':{},'edges':[],'lastAccessMinutes':{id:10 for id in tabs}}))
    return {'description':'Reserved, manually written synthetic windows. No examples entered training or validation. Intended group labels are separate from the inputs.',
            'documents':docs,'versions':windows}


if __name__=='__main__':
    (OUT/'handwritten.json').write_text(json.dumps(challenge(),indent=2,ensure_ascii=False)+'\n')
