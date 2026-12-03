"""Generate deterministic local training data from authored browsing scenarios."""
import gzip
import hashlib
import json
import random
from collections import Counter, defaultdict
from pathlib import Path

from corpus_catalog import SCENARIOS

HERE = Path(__file__).parent
OUT = HERE / "data"
OUT.mkdir(exist_ok=True)
RNG = random.Random(122026)
SPLITS = ("train", "validation", "test")
ENTITIES = (
    ["Alder", "Riverside", "Juniper", "Westfield", "Cedar", "Meadowbrook", "Brookline", "Lakewood", "Harborview", "Willow"],
    ["Pinecrest", "Seabrook", "Ridgemont", "Ashford"],
    ["Oakridge", "Newhaven", "Foxfield", "Silverbrook"],
)
STYLES = {
    "learn": ("article", "lesson", "talk", "notebook", "conversation"),
    "read": ("article", "notebook", "talk", "catalog", "conversation"),
    "buy": ("store", "reviews", "catalog", "notebook", "conversation"),
    "meet": ("event", "notebook", "talk", "article", "conversation"),
    "build": ("notebook", "article", "store", "reviews", "conversation", "talk"),
    "train": ("event", "lesson", "reviews", "notebook", "conversation"),
    "make": ("notebook", "lesson", "reviews", "article", "conversation"),
    "trip": ("article", "event", "reviews", "notebook", "conversation"),
}
HOSTS = {
    "article": ("medium.com", "substack.com", "wordpress.com", "example.org"),
    "lesson": ("classroom.google.com", "canvas.instructure.com", "youtube.com", "docs.google.com"),
    "talk": ("youtube.com", "vimeo.com", "reddit.com", "example.org"),
    "notebook": ("docs.google.com", "notion.so", "drive.google.com", "office.com"),
    "conversation": ("reddit.com", "discord.com", "forum.example.org", "groups.google.com"),
    "store": ("amazon.com", "ebay.com", "store.example.org", "etsy.com"),
    "reviews": ("reddit.com", "youtube.com", "amazon.com", "review.example.org"),
    "catalog": ("search.example.org", "amazon.com", "pinterest.com", "catalog.example.org"),
    "event": ("lu.ma", "eventbrite.com", "meetup.com", "calendar.google.com"),
}
# Each split uses different headline frames AND independent sentence frames.
# Bodies alternate practical details with a second topic from the same intent.
FRAMES = {
    "article": [
        ("{A} explained;Inside {a};A closer look at {a};A beginner's guide to {a}", "The author traces {a} before turning to {b}.;This guide compares {a} with {b} using a worked example.;Start with {a}. The section on {b} covers a different part of the problem."),
        ("What I learned about {a};Understanding {a}", "This account of {a} puts the findings alongside {b}.;The piece opens with {a}, then examines {b} in depth."),
        ("An introduction to {a};Behind the scenes with {a}", "The writer explores {a} through examples. The last section follows up on {b}.;A reader asked about {a}, so this article works through it and links to {b}."),
    ],
    "lesson": [
        ("{A} worksheet;Practice with {a};Notes for class on {a};{A} – review questions", "Today's examples cover {a} and {b}. Bring your draft to the next session.;Explain {a} in your own words. Compare the result with {b}.;We revisited {a} before trying the activity about {b}."),
        ("{A} | guided practice;Exercises on {a}", "Read the passage about {a} and work through the questions concerning {b}.;Our next session covers {a}. Upload the written exercise on {b} by Thursday."),
        ("{A} recap;Class handout — {a}", "Follow the first exercise on {a}, then tackle {b} without the worked solution.;The instructor gave feedback on {a} and added a second example on {b}."),
    ],
    "talk": [
        ("Watch: {a};{A} walkthrough;A conversation about {a};{A} in five minutes", "The speaker demonstrates {a}; the second half takes questions about {b}.;Chapters include {a} and a short segment on {b}.;The recording opens with {a} and ends with an example of {b}."),
        ("Replay | {a};Talk notes: {a}", "The guest's presentation on {a} is followed by audience questions on {b}.;The transcript links {a} to an earlier discussion of {b}."),
        ("{A} on camera;Listening back to {a}", "Jump to the segment about {a}. Viewers asked for a longer explanation of {b}.;The first clip shows {a}; annotations highlight {b} later in the recording."),
    ],
    "notebook": [
        ("{A} — working notes;{A} draft;{A}, next steps;{E} notebook: {a}", "Current focus: {a}. Follow up on {b} before the next check-in.;We recorded what we know about {a}. Open question: {b}.;Today's update includes {a} and our first notes about {b}."),
        ("Revised plan for {a};{E} scratchpad | {a}", "Our shared document covers {a}. One outstanding item concerns {b}.;I added an entry on {a} after reviewing the notes about {b}."),
        ("Progress log — {a};{E} working copy: {a}", "Review the changes to {a} and decide how to handle {b} next week.;This draft records our decisions about {a}. A later paragraph discusses {b}."),
    ],
    "conversation": [
        ("Anyone tried {a}?;Advice about {a};Discussion: {a};Question for the group: {a}", "I'm trying to understand {a}. Has anyone compared it with {b}?;A few replies mentioned {b} while discussing {a}.;Someone shared a detailed answer about {a} with a link to {b}."),
        ("Following up on {a};Does anyone know more about {a}?", "The original poster asked about {a}. Members suggested looking into {b} as well.;We went back and forth about {a} and collected a few pointers for {b}."),
        ("What's your experience with {a}?;A thread on {a}", "I've read conflicting advice on {a}. Would knowing more about {b} change the answer?;The discussion started with {a}; another member brought up {b}."),
    ],
    "store": [
        ("{A} | options and pricing;{A} product details;Compare {a};{A} – supplier listing", "Check specifications and availability for {a}. The buyer also compared {b}.;Compare options for {a} and check the seller's specifications.;This listing includes sizes, delivery estimates and returns for {a}."),
        ("Find {a} in stock;{A} — supplier comparison", "The current catalogue entry lists {a}. I saved {b} for comparison.;This seller shows variations on {a}, dimensions and delivery costs."),
        ("{A} availability;New listings for {a}", "Compare the offer for {a} against another option before ordering.;The specification table for {a} sits below the price and available options."),
    ],
    "reviews": [
        ("{A}: what worked;Comparing {a};Field notes on {a};{A} tested", "I tried {a} first and then compared it with {b}. Here are my notes.;The review looks at {a} in practice, with a separate discussion of {b}.;Several readers asked whether {b} changes the results for {a}."),
        ("Pros and cons of {a};{A} after a month", "The reviewer spent time with {a} and compared it with {b}.;This review weighs two options and explains where {a} made a difference."),
        ("Is {a} worth it?;First impressions of {a}", "An independent write-up weighs {a} and considers {b} as a second option.;The author gives examples of when {a} worked well and when it fell short."),
    ],
    "catalog": [
        ("Saved results for {a};Browse {a};My shortlist: {a};Comparisons for {a}", "The list starts with {a}. I'm also considering {b}.;I've set aside three options for {a} before looking at {b}.;The filters show current availability for {a}."),
        ("New results: {a};Collected options for {a}", "This shortlist includes {a} and related options for {b}.;Items tagged {a} can be sorted by availability."),
        ("{A} | saved items;Look up {a}", "Return to these results for {a} after comparing {b}.;A few listings for {a} have new reviews."),
    ],
    "event": [
        ("{E} | {a};Register for {a};{A} – details and schedule;{E} calendar: {a}", "The hosts shared details for {a}. Also on the agenda: {b}.;Register for the session on {a}. The organizers will cover {b} after the break.;The schedule names {a} as the main activity, followed by {b}."),
        ("Join us for {a};{A} at {E}", "Check in before the session about {a} begins. We will leave time for {b}.;The event listing for {a} has the timetable, contact person and notes on {b}."),
        ("{E} invites you: {a};Attendee guide to {a}", "Attendees can find the room for {a} and the optional session for {b} here.;Confirm your place for {a}; registration closes the night before."),
    ],
}
GENERIC = (["Untitled document", "Home", "Lesson", "Dashboard", "Meeting"], ["Workspace", "Today's reading", "Class notes"], ["Shared page", "New tab", "Activity", "Open document"])

def write(name, rows):
    digest = hashlib.sha256()
    with (OUT / name).open("wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=6, mtime=0, filename="") as output:
        for row in rows:
            line = (json.dumps(row, separators=(",", ":"), ensure_ascii=False) + "\n").encode()
            digest.update(line)
            output.write(line)
    return digest.hexdigest()

def materialize():
    docs = []
    pairs = []
    for row in SCENARIOS.splitlines():
        project, group, style, *inventories = row.split("|", 5)
        for si, split in enumerate(SPLITS):
            vocab = inventories[si].split(";")
            target = (320, 64, 64)[si]
            seen = set()
            while len(seen) < target:
                a, b = RNG.sample(vocab, 2)
                entity = RNG.choice(ENTITIES[si])
                form = RNG.choice(STYLES[style])
                titles, bodies = FRAMES[form][si]
                values = {"a": a, "A": a[0].upper() + a[1:], "b": b, "E": entity}
                title = RNG.choice(titles.split(";")).format(**values)
                if RNG.random() < .12:
                    title = RNG.choice(GENERIC[si])
                body = RNG.choice(bodies.split(";")).format(**values)
                text = title + ". " + body
                if text in seen:
                    continue
                seen.add(text)
                index = len(docs)
                docs.append(dict(id=f"d{index:05d}", split=split, title=title, body=body,
                                 host=RNG.choice(HOSTS[form]), category=group, projectId=project,
                                 pageType=form, text=text))
    for split in SPLITS:
        pool = [d for d in docs if d["split"] == split]
        by_project, by_form, by_host, by_domain = (defaultdict(list) for _ in range(4))
        for d in pool:
            by_project[d["projectId"]].append(d)
            by_form[d["pageType"]].append(d)
            by_host[d["host"]].append(d)
            by_domain[d["category"]].append(d)
        keys = set()
        def add(a, b, label, kind):
            key = tuple(sorted((a["id"], b["id"])))
            if a is b or key in keys:
                return False
            keys.add(key)
            # Text-positive pairs frequently have NO activity. Negatives can
            # also be visited together, so a bidirectional activity edge by
            # itself is never a guaranteed answer.
            counts = [0, 0, 0, 1, 2, 3, 5, 8] if label else [0, 0, 0, 0, 1, 1, 2, 4]
            pairs.append(dict(a=key[0], b=key[1], label=label, split=split, kind=kind,
                              usage={"switches": RNG.choice(counts), "opener": RNG.random() < (.19 if label else .07)}))
            return True
        for d in pool:
            same = by_project[d["projectId"]]
            for i in range(5):
                for _ in range(120):
                    other = RNG.choice(same)
                    if i < 3 and (d["host"] == other["host"] or d["pageType"] == other["pageType"]):
                        continue
                    if add(d, other, 1, "intent_positive"):
                        break
            for kind, negatives in (("same_host", by_host[d["host"]]), ("same_domain", by_domain[d["category"]]),
                                    ("same_form", by_form[d["pageType"]]), ("same_domain", by_domain[d["category"]]),
                                    ("random_negative", pool)):
                for attempt in range(80):
                    other = RNG.choice(negatives if attempt < 50 else pool)
                    if other["projectId"] == d["projectId"]:
                        continue
                    actual_kind = kind if attempt < 50 else "random_negative"
                    if add(d, other, 0, actual_kind):
                        break
        # Shared supplies with identical visible content can serve several
        # projects. These pairs teach the activity scorer, not the text encoder.
        for item in AMBIGUOUS[split]:
            raw, purposes = item.split("|")
            possible = purposes.split(",")
            title = raw[0].upper() + raw[1:]
            body = "Dimensions, materials and available quantities are listed below."
            d = dict(id=f"d{len(docs):05d}", split=split, title=title, body=body, text=title+". "+body,
                     host="amazon.com", category="context-dependent", projectId=None, pageType="store")
            docs.append(d)
            for _ in range(20):
                project = RNG.choice(possible)
                anchor = RNG.choice(by_project[project])
                key = (d["id"], anchor["id"])
                if key in keys: continue
                keys.add(key)
                # Same pair with two distinct usage traces. Either placement
                # could be correct. Without those traces intent is unknowable.
                for label in (0, 1):
                    pairs.append(dict(a=d["id"], b=anchor["id"], label=label, split=split,
                                      kind="behavior_ambiguous", usage={"switches": RNG.choice([4,6,7,9]) if label else RNG.choice([0,0,1]),
                                                                      "opener": bool(label and RNG.randrange(2))}))
    return docs, pairs

AMBIGUOUS = {
 "train":["nylon cord 100 feet|vex-robot,stage-production,hiking", "black hook and loop straps|conrad-optics,track-team,software-maintenance", "double-sided adhesive dots|ceramics,stage-production,gift-shopping","stainless wire cutters|woodworking,vex-robot,gardening","compact canvas tote|clothing,grocery-run,gift-shopping","AA rechargeable cells|photography,vex-robot,consumer-electronics","pack of clear sleeves|debate,english-class,assigned-reading","blue polyester ribbon|track-team,weddings,stage-production"],
 "validation":["clear craft tubing|ceramics,conrad-optics,gardening","black nylon webbing|hiking,stage-production,track-team","brass eyelets|clothing,vex-robot,stage-production","small zip pouches|travel,gift-shopping,photography"],
 "test":["braided polyethylene line|vex-robot,hiking,stage-production","micro camera ribbon|conrad-optics,consumer-electronics,photography","white marking tape|track-team,stage-production,woodworking","steel spring clips|photography,vex-robot,stage-production"],
}

def main():
    docs, pairs = materialize()
    from corpus_challenge import make_challenge
    cdocs, challenge = make_challenge()
    docs.extend(cdocs)
    digests = {name: write(name, rows) for name, rows in [
        ("documents.jsonl.gz", docs), ("pairs.jsonl.gz", pairs), ("challenge.jsonl.gz", challenge)]}
    stats = dict(documents=dict(Counter(d["split"] for d in docs)), pairs=dict(Counter(p["split"] for p in pairs)),
                 labels=dict(Counter(p["label"] for p in pairs)), challengePairs=len(challenge),
                 projectCount=len({d["projectId"] for d in docs if d["split"] == "train" and d["projectId"]}),
                 pairKinds=dict(Counter(p["kind"] for p in pairs)), uncompressedSha256=digests)
    (OUT / "counts.json").write_text(json.dumps(stats, indent=2) + "\n")
    print(json.dumps(stats, indent=2))

if __name__ == "__main__":
    main()
