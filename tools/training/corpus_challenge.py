"""Independent hand-written cases. No generated frames or training product titles."""
from itertools import combinations

# Two or more page texts per intended group. Each scene combines plausible
# neighboring intents, making cross-group negatives more informative than
# random internet pages. These texts must not be used to train the encoder.
SCENES = [
 [
  ("Hackathons", [
   ("lu.ma","Build through the night","Arrive solo or with two friends. Ship a prototype by breakfast and pitch it to Sunday's judging panel at the hackathon."),
   ("devpost.com","Ember Jam entries","Hackathon teams can upload their demo films until the project gallery closes at noon."),
   ("university.example","Registration portal","Badge pickup for the 36-hour student buildathon opens at the engineering studio.")]),
  ("Community technology talks",[
   ("lu.ma","Evening at the observatory","Local developers will share three short talks and then chat over coffee. Bring questions for the speakers."),
   ("meetup.com","Software people after work","Join the recurring open-source users meeting. Tonight we discuss accessibility in command-line tools.")]),
  ("Household shortcuts",[
   ("youtube.com","Six hacks that save space","Roll your towels into thirds and tuck spare linens inside a pillowcase."),
   ("life.example","Tidy the junk drawer","Lost charger cables slide through a binder clip attached to the desk.")])],
 [
  ("History", [
   ("classroom.google.com","Week nine","Use the unit on world history to explain how Tokugawa policy shaped trade around Edo."),
   ("docs.google.com","Source response","Explain the reshaping of labor under early textile industrialization in Egypt and southern India."),
   ("search.example","Lecture notes","Interview with a historian about land, serfs and the power of the medieval Church.")]),
  ("Browser settings", [
   ("support.example","Earlier pages","Open the browser's history menu to find a closed page from yesterday."),
   ("docshelp.example","Who edited line seven?","The file's version history lists earlier copies with each contributor's changes.")])],
 [
  ("English coursework",[
   ("classroom.google.com","Workshop draft","Submit a thesis contrasting shifts in narrative perspective in the required novel."),
   ("docs.google.com","Margin comments","The closing paragraph should connect the author's imagery to the passage about loss. Add a properly cited quotation.")]),
  ("Reading for fun",[
   ("library.example","My hold just arrived","The next installment of the seaside mystery is available to borrow as an audiobook."),
   ("reddit.com","Books to take on holiday","I'm looking for a breezy mystery to read on the beach with no discussion questions or deadlines.")])],
 [
  ("Wearable eye-tracking prototype",[
   ("amazon.com","Six-pin image module","Low-profile monochrome camera board fits behind the lens of the gaze-tracking glasses. Includes a flexible cable."),
   ("design.example","Mount revision","Move the prototype's pupil camera 2 mm toward the nose and preserve the LED sight line.")]),
  ("Competition robotics",[
   ("amazon.com","Low-stretch draw line","Pre-stretched cord for our VEX lift spool, rated for repeated cycling at competition loads."),
   ("team.example","Second match rebuild","The robot winch slipped in autonomous. Retie the lift line and verify full travel before inspection.")]),
  ("Sailing hardware",[
   ("amazon.com","Replacement halyard","This braided sail line matches the dinghy mast sheave and resists saltwater abrasion."),
   ("sailing.example","Rigging before launch","Check the mainsail halyard and shackle before walking the boat down the slipway.")])],
 [
  ("Sports gear",[
   ("amazon.com","Spike length chart","Check our athletics league's permitted pin length before ordering shoes for Friday's sprint meet."),
   ("school.example","Equipment list","Sprinters should bring blocks, their club vest and one pair of track spikes.")]),
  ("Everyday clothing",[
   ("amazon.com","City walking sneakers","Looking for cushioned shoes that pair with jeans on my commute."),
   ("clothing.example","Weekday wardrobe","This overshirt, cotton trousers and plain sneakers work for a casual office.")])],
 [
  ("Biology",[
   ("school.example","Assignment","Trace how duplicated chromosomes reach opposite poles in an onion root cell. Label anaphase on the sketch."),
   ("youtube.com","Lesson clip","This biology animation follows messenger RNA from transcription in the nucleus through translation.")]),
  ("Chemistry",[
   ("school.example","Assignment","Use the neutralization curve to calculate the unknown concentration of sodium hydroxide."),
   ("lab.example","Worksheet","Balance the chemical reaction and use the mole ratio to predict how much salt remains.")])],
 [
  ("Travel planning",[
   ("maps.example","On arrival","After the airport bus reaches the terminus, the hotel is a short walk from the night market."),
   ("booking.example","Reservation details","The twin room includes luggage storage on departure day, which fits our return train.")]),
  ("Aircraft spotting",[
   ("photos.example","Runway at dusk","A long lens picks out the arriving airliner's tail against the terminal windows."),
   ("club.example","Saturday observation deck","The spotters' group will photograph the new livery from the airfield fence.")])],
 [
  ("Dinner planning",[
   ("food.example","Kitchen notes","Simmer the tomatoes until thick; spoon the ragù over a tray of roasted eggplant."),
   ("notes.example","Sunday dinner","Prep the sauce on Saturday so the vegetable bake only needs thirty minutes in the oven.")]),
  ("Grocery shopping",[
   ("store.example","Current basket","Save the coupon on two jars of tomato paste and check availability for pickup."),
   ("amazon.com","Compare pantry prices","The family-sized lentil bag costs less per ounce. Add it to the weekly food order.")])],
 [
  ("Math",[
   ("classroom.google.com","Practice set B","Estimate the area below the given function using six rectangles of equal width."),
   ("student.example","Calculus practice","Determine the derivative of the composite function and evaluate the tangent slope at x equals two.")]),
  ("Designing a shelf",[
   ("maker.example","Drawing revision","Shorten the shelf span so the center stays level under the load of hardback books."),
   ("hardware.example","Brackets for the alcove","Find concealed steel brackets rated for a deep oak shelf on plaster walls.")])],
 [
  ("Basketball team",[
   ("calendar.google.com","League fixture","Meet at the gym before tipoff for shooting practice and defensive assignments."),
   ("team.example","Training sheet","The point guard starts the transition drill. Wings fill the lanes before finishing at the rim.")]),
  ("Concert tickets",[
   ("calendar.google.com","Doors at seven","The horn section opens for a visiting soul quartet in the school's auditorium."),
   ("tickets.example","Seat selection","The balcony offers the clearest view of the band; check the encore time before buying.")])],
 [
  ("Internship applications",[
   ("notion.so","Shortlist","Tailor the résumé for the summer analyst opening and confirm the reference request went through."),
   ("careers.example","Application saved","Upload your cover letter before 5 p.m. to be considered for the software internship.")]),
  ("Software development",[
   ("github.com","Review requested","The new parser leaks memory when several empty records arrive in one chunk."),
   ("issues.example","Patch staging","Run the integration checks after cherry-picking yesterday's regression fix.")])],
 [
  ("Art studio",[
   ("amazon.com","Clear medium 250 ml","Pour a little glazing medium on the palette to make translucent acrylic overlays."),
   ("arts.example","Painting workshop","Build the color gradually with a thin glaze over the dry underpainting.")]),
  ("Home improvement",[
   ("amazon.com","Window glazing kit","Remove cracked putty before bedding a replacement pane in the wooden sash."),
   ("repair.example","Window restoration","Press glazing points into the window frame and repaint the putty once it cures.")])],
]

def make_challenge():
    docs, pairs = [], []
    for n, scene in enumerate(SCENES):
        indexed = []
        for name, pages in scene:
            for host,title,body in pages:
                key = f"c{len(docs):04d}"
                docs.append(dict(id=key, split="challenge", host=host, title=title, body=body, text=title+". "+body,
                                 category=name, projectId=f"scene{n}:{name}", pageType="authored"))
                indexed.append((key,name))
        for (a,p),(b,q) in combinations(indexed,2):
            pairs.append(dict(a=a,b=b,split="challenge",label=int(p==q),kind="authored",usage={"switches":0,"opener":False}))
    return docs,pairs
