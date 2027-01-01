# Cohere

Agree, disagree or pass. See where everyone stands: **[cohere.fyi](https://cohere.fyi)**

Cohere is a fast, phone-first site for going through a lot of questions and finding out what people have in common. You sign in with [Bluesky](https://bsky.app), answer in public, and see how you compare with everyone on Cohere. If you are not sure what to say, each starter question has a short background explaining where the idea comes from and the best reasons on both sides. And below each question is what people say about it on Bluesky. Everything happens in the browser first, so there is nothing to wait for between one answer and the next.

![Three phone screens: a list of questions with the breakdown under each answered one, a question with its result, and a page that says how often you side with most people](docs/screenshot.png)

<sub>The numbers in the picture are made up (`npm run demo`).</sub>

## Fast hands

- **Top** opens first. Reviewers can put a question higher or lower in the list. Within each priority, the questions with the most answers come first. Choose **Popular** for the usual order by answers, **Trending** for recent interest, **New** for the latest questions or **Shuffle** for a random order. Search still ranks matches by relevance unless you choose **New**.
- **On a phone**, only the question you are on shows its buttons. Tap one, and the next question comes to where your thumb already is. Or pull a question aside: to the right to agree, to the left to disagree.
- **Changed your mind?** Open a statement to see your answer highlighted just below it. Tap **Agree**, **Pass** or **Disagree** to change it, or **Take back my answer** to leave it unanswered.
- **On a keyboard**, <kbd>A</kbd> or <kbd>←</kbd> agrees, <kbd>S</kbd> passes and <kbd>D</kbd> or <kbd>→</kbd> disagrees. These keys also change your answer to the selected question. <kbd>Backspace</kbd> takes back your last answer and puts you on that question again, so that you can give another one. <kbd>J</kbd> and <kbd>K</kbd> go down and up, <kbd>Z</kbd> goes back to your last answer and leaves it as it is, <kbd>Enter</kbd> opens a question and <kbd>Esc</kbd> leaves it again.
- **An answer can say more, but never has to.** Three bars beside it say that you care a lot, or only a little, and a bookmark keeps the question under _Revisit_. The keys for that are <kbd>W</kbd> and <kbd>R</kbd>. Together with <kbd>Shift</kbd>, <kbd>A</kbd> and <kbd>D</kbd> also say that you care a lot, and <kbd>S</kbd> that you want to come back.
- **Spicy questions** are off at first. Tap the pepper beside Search to mix in more candid questions about sex, money and relationships. This browser remembers your choice. Turning it off hides the questions here. Everyone signed in who turns them on can still see where you took a side.
- **Want to know more first?** Rest the mouse on a question, press <kbd>I</kbd>, or tap the small book on a phone. Up comes what the question is about, why people agree and why they disagree, and where it comes from. It never gets in the way: all of it is there at once, the mouse goes right through it, and it is gone as soon as that is on another question. If you use the key, it goes along from one question to the next. The question's own page has what is known about it as well, and where to read or watch more.
- **Want to say why?** Once you have answered, a small speech bubble beside the bookmark opens a field right below the question, and <kbd>E</kbd> does the same for your last answer. What you write there becomes a post of yours on Bluesky, and you are back where you were in the list. Where direct posting is off, you can still write here and choose **Continue on Bluesky** to take your draft and the question link with you. What others say stays out of the list: only their number shows, and the rest is on the question's own page.
- **Who agrees with you?** After you answer, open the question to see which people you follow and which of your followers agree or disagree. Hover over a picture for a name and handle, or select it to open that person’s profile. Open People with <kbd>G</kbd> then <kbd>P</kbd>. Start with everyone, or pick _Network_ for the people you follow on Bluesky and your followers. See either group on its own, or pick _Mutuals_ for people you follow who follow you back. Sort by who agrees most or least, who has answered the most questions or who joined Cohere most recently. Passes don’t count here. Once you’ve both taken a side on the same ten questions, you’ll see a match percentage.
- **Have a statement in mind?** Choose _Propose a statement_ or press <kbd>C</kbd> to preview a public post from your Bluesky account. Start from a topic to see its subtopics first. Start from a subtopic and it’s already selected. Nothing goes out until you post.
- **Would you agree if it were more specific?** Tap the branching icon beside a question or choose _Propose a refinement_ on its page. The icon stays after a pass. Edit the original wording and preview the post. Once a reviewer publishes a refinement, you can answer it separately. Open the original to show or hide its refinements. They open for you when you answer.
- **Which statements should we add?** Open Proposals with <kbd>G</kbd> then <kbd>B</kbd>. See the most liked, newest, most discussed, integrated or your own proposals. Likes help reviewers gauge interest. Reply on Bluesky to discuss the wording. You can take a side when a reviewer publishes the final wording.
- **Something to say?** <kbd>T</kbd> takes you to what people say about the question on Bluesky, on the question's own page, and into the field for a post of your own. <kbd>⌘</kbd> <kbd>Enter</kbd> (or <kbd>Ctrl</kbd> <kbd>Enter</kbd>) sends it: it becomes a post of yours on Bluesky with the question attached, and it is on the page at once. The first time, Bluesky asks whether the site may post for you. You can reply to a post in the same way, right below it. <kbd>↓</kbd> leads from the field to what others have said. There, <kbd>J</kbd> and <kbd>K</kbd> go from post to post, <kbd>R</kbd> replies to the one you are on, <kbd>O</kbd> opens it on Bluesky, and <kbd>Esc</kbd> takes you back to the question, and from there to the list. The field opens while the site checks permission. If that check fails, pressing **Post** tries again and keeps your draft.
- **Not sure yet? Sit with it.** Pull the small circle out of the question you are on. The further it comes, the longer you sit with that question, from one minute to half an hour. Everything else goes quiet, the circle gets smaller while the time goes by, and a gong says when it is over. Then you can answer, or pull again to go on. The key for it is <kbd>M</kbd>, and none of it ever leaves your browser.
- <kbd>⌘</kbd> <kbd>K</kbd> (or <kbd>Ctrl</kbd> <kbd>K</kbd>) finds questions, topics and everything there is to do. <kbd>?</kbd> shows all shortcuts, and stays open while you try them.

## Run it on your computer

You need [Node](https://nodejs.org) 22.18 or newer and [Docker](https://www.docker.com).

```sh
npm install
npm run dev     # database, server and website: http://127.0.0.1:5173
```

There you sign in with your own Bluesky account. To look around among 400 made-up people, and to be any of them, start this instead:

```sh
npm run demo    # the same, with a made-up Bluesky. It says whom you can sign in as
```

To try the owners' side as well, put `REVIEW_KEY=at-least-twenty-characters` in front of either one.

| Command                                   | What it does                                                                                                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                                | Server, sync engine and list logic, against a real Postgres (`npm run dev` starts it)                                                    |
| `npm run e2e`                             | The built site on phone Safari, phone Chrome and desktop. Once before that: `npx playwright install chromium webkit` and `npm run build` |
| `npm run lint`                            | Style and common mistakes. `npm run format` fixes what it can                                                                            |
| `npm run typecheck`                       | Types                                                                                                                                    |
| `docker compose --profile app up --build` | The whole thing as it runs in production: http://127.0.0.1:3000                                                                          |

## How it works

One small Node server, one Postgres database, and a browser that does most of the work.

```
 tap ──► memory ──► screen              (the same frame)
           ├──────► IndexedDB           (milliseconds later: survives closing the tab)
           └──────► POST /api/push      (in small batches, repeated until it arrives)
                         │
                      Postgres ──► /api/live ──► everybody else's screen (about a second later)
                         ▲
                      Bluesky              (once an hour: names, pictures, who follows whom.
                                            All the time: who posts about a question)
```

- **Everything is local.** Topics, questions and tallies live in IndexedDB. Lists, filters, search and counts are worked out in the browser, so they work offline too. A first visit gets its questions together with the page.
- **Sync is one idea.** The browser asks for "everything since X" and gets it from a single database snapshot. Every message can safely be sent or received twice, so whatever goes wrong, the cure is to try again. The live stream is the same for everybody and cannot say which of the answers are yours. So what you say on another device shows when you come back to a page, or half a minute later if you are looking at it.
- **Everything moves on a few springs** ([Motion](https://motion.dev)). The page is in its final state at once, and is then shown on its way there. So a tap always hits what is really there, one change can begin in the middle of another, and the browser can play it all without this page's help. Whoever has asked their device for less motion gets short fades instead.
- **People are who they are on Bluesky.** Signing in asks Bluesky for nothing but who somebody is, and the server throws away what it gets for that as soon as it knows. So signing in lets it neither post for anybody nor read their messages. From then on, a random token in a cookie says who it is, and the database only has a hash of it.
- **Whom people follow is a copy.** The server gets it from what Bluesky shows to everybody, and works out from it what the people around you think. Signing in, profiles, proposals and conversations can wait for Bluesky. Answering a question never does.
- **Every starter question has a background.** For each of the 933 starters, you can read where the idea comes from, the case for each side and what is known, with links to sources. AI researchers write these in advance and a second reader checks the claims. The site says that AI can make mistakes. Anyone can read and correct the files in [the background folder](seed/background). The server never calls an AI. The browser normally saves a copy for offline reading. It can skip the download when data saver is on.
- **Conversations stay on Bluesky.** The server follows the public stream of everything that is posted there. Whenever a post links to a question's page here, or answers or quotes such a post, it makes a note of where that is, who wrote it and when. What it says comes from Bluesky when somebody looks, or is at most a minute old. So whoever changes or deletes a post over there does that here as well. Everybody can read along, but some people only show their posts to whoever is signed in, and then it is the same here. If one of two people blocks the other, neither gets to see what the other says. You can start a post here. If direct posting is off, choose **Continue on Bluesky** and leave the question link in your post so it shows up here.
- **The site can post for whoever lets it.** That is off until `POSTING_KEY` is set. Then somebody who is signed in can send a post or an answer from here, and it goes to their own account on Bluesky as a post like any other. An answer goes below the post that it answers. A new thread is their words and nothing else, with a card below it that leads to the question. For this, Bluesky asks them once more, on a page of its own, and for no more than writing posts and adding a picture to them. So the site can never change or delete a post, follow anybody or read messages. What Bluesky hands over for that is kept on the server, one for each person, and locked with `POSTING_KEY`, which is not in the database. The site gives it back when they say so, when they sign out of their last browser, when they delete everything here, and at the latest when none of their browsers has been here for 400 days.
- **Proposals ask for a permission of their own.** They work with likes as well, so what people allow there also covers those. It is kept in the memory of the server for at most an hour, for one browser, and has nothing to do with `POSTING_KEY`.
- **A post is written once.** The browser makes up a key for each one, and the server writes down which post belongs to it before it sends anything. Whatever is sent again, because no reply came, leads to the post that is there. A new post is on the page at once, on its writer's word, and comes from Bluesky like all the others as soon as it shows it there. The server keeps that note for a day: which post it was, and never what it says.
- **A link to a question shows the question.** Wherever such a link is posted, the preview is a picture of the statement itself, with its topic and, once five people have answered, how they answered. Before that it shows the three buttons, because one or two answers say more about who gave them than about the question. The server draws the picture when somebody asks for it, with the letters of the site's own font as shapes ([fontkit](https://github.com/foliojs/fontkit)) and [resvg](https://github.com/thx/resvg-js) to make a PNG of them, so it needs no browser. A picture's address changes whenever the picture does. So whoever reads the page gets the picture of that moment, and may keep it for good. Spicy questions have a generic preview and ask you to turn them on before showing the words. The card of a post that is written from here keeps to that as well. A question in letters that the font lacks, such as emoji or Chinese, shows the picture of the site.
- **Answers are public.** Whoever is signed in can open a profile and see where that person agrees and disagrees. Once you answer a question, its page also shows who among your Bluesky follows and followers took each side. Passes and answer times stay private. How much people care only shows as a share of those who agree, and of those who disagree: in steps of ten percent, and from ten people on. What somebody wants to revisit is for nobody but themselves. If one of two people blocks the other on Bluesky, neither gets to see the other's profile, and they are gone from each other's lists the next time the server looks at whom they follow. That is every ten minutes for whoever is here, and once a day for everybody. Whoever deletes everything takes their answers out of every total, and the questions they asked stay without a name. What they have posted on Bluesky stays until they delete it there, whether they wrote it there or from here.

| Where                         | What                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `src/sync`                    | The sync engine: `store.ts` (memory), `local.ts` (IndexedDB), `engine.ts` (network) |
| `src/pages`, `src/components` | The screens (React, Tailwind, shadcn/ui)                                            |
| `src/lib`                     | Lists, keys, swiping, and how things move: `motion.ts`, `glide.ts`, `reveal.ts`     |
| `server`                      | API, live updates and page rendering (Hono), and all that has to do with Bluesky    |
| `shared`                      | The messages both sides exchange, and the rules for a good question                 |
| `migrations`                  | The database. Triggers keep the tallies right and announce every change             |
| `seed`                        | The starter questions, their topics, and what there is to know about each of them   |

## Look after it

### Questions

- **Add or reword starter questions** in [`seed/questions.json`](seed/questions.json) and push. Votes belong to a question's `id`, so keep the id when you fix the wording, and use a new one when you change the meaning. Otherwise people's profiles say that they agree with something they have never read. The search looks at the `description` of a question's topic as well (though not at the one of the area above it), so that is the place for words that people would look for.
- **Mark a starter question as spicy** with `"spicy": true` beside its `body`. Leave that out for an ordinary one. This changes what people see, including in search and on profiles. The browser still gets every question, so the setting does not keep anything private.
- **Correct what it says about a question** in [`seed/background`](seed/background) and push. Every topic has a file of its own there. A number like `[2]` in a text leads to the second of the `links` below it, so mind the order when you add one or take one away. `npm run background check` says whether a text keeps to [the rules](seed/background/README.md), numbers that lead nowhere included, and `npm test` asks the same of all of them. Include a background with each new starter. See [the guide](seed/background/README.md) for how to research and check it. Run `npm run background todo` to find any missing ones. Visitors can still submit questions without backgrounds.
- **Take a question down**: in Railway, open the Postgres service, then Data, then `questions`. Find the question by its id, which is in its address, and change its `status` to `hidden`. It disappears from every screen in about a second, and nobody can ask it again in the same words.
  Deleting the row works as well, but takes the answers with it, and somebody can ask it again.
- **Propose a statement** with a public Bluesky post for [review](#review-submissions). Existing private submissions still wait for a decision. Older browsers return unsent drafts to their authors, who can choose whether to post them publicly.
- **What visitors have asked** is a list of its own, at the top of Topics. The newest first: `/?from=visitors&sort=new&show=all`.
- **Let people reach you.** If you set `CONTACT` to an email address, every question's page shows it to people who find something wrong with the question. Do that before strangers use the site, because otherwise they cannot reach you. The [Terms of Service](https://cohere.fyi/terms) and [privacy policy](https://cohere.fyi/privacy) also show it because whoever is suspended by Bluesky usually cannot sign in here any more. Unless they are still signed in, writing to you is their only way to have everything deleted.

### Review submissions

Set `REVIEWER_DIDS` on the server to the reviewers’ permanent Bluesky account IDs, separated by commas or spaces. Check each DID against its account first. Handles can change. Keep the list out of the repository. With a list in place, only those accounts can review, even if a browser remembers a key.

Sign in as usual. Choose **Review** in the desktop sidebar or open **You** and tap **Questions to review**. That link also counts reported posts and shows a separate count for public proposals. You can go straight to `/review` or find **Review** in the command menu. Both reviewers see the same queues and either can decide alone.

- **Existing direct submissions** are listed oldest first. Check the wording and topic, edit either if needed, then choose **Publish**. For a duplicate, use the suggestions or **Find a duplicate** and choose **Same as this** → **Join them**. If two copies are waiting, publish one first. **Decline** returns the text to the author and keeps it off the site. Cohere tells the author the outcome. Answers never move to a different statement.
- **Public proposals** appear separately when `PROPOSAL_DID` is configured. Select up to twelve related posts. Edit the final wording, pick a topic and choose **Publish statement**, or find an existing question and choose **Link here**. The question credits the original threads. Likes and replies help reviewers gauge interest. They never publish a statement automatically. **Decline and hide** removes the proposal and its replies from Cohere. They stay on Bluesky.
- **Refinements** show the original statement in the queue. Check that the new wording makes it more specific. The form starts with the original’s topic and spicy setting. You can combine proposals that refine the same statement and include ordinary proposals too. **Publish statement** adds a new question linked to the original. **Link here** only credits the posts on an existing question.

The first decision stands. If you still see a question the other reviewer handled, trying to decide it shows what happened. Use **Refresh** in Public proposals to see what’s still open.

Sites without `REVIEWER_DIDS` can still use `REVIEW_KEY` (at least 20 characters). Anybody with that key can open `/review` without signing in. The browser remembers the key until you choose **Forget the key on this device**. If you remove the last named reviewer, also remove any old key to keep review closed.

### Set feed priority

Choose **High**, **Medium** or **Low** under **Feed priority** before publishing a direct submission or a public proposal. Every question starts at **Medium** unless you choose otherwise. To change a published question, including a starter, open its page, choose a level and press **Save priority**. Only reviewers see the controls.

On **Top**, High comes first, then Medium, then Low. This applies to the home feed and topics. The order stays put while someone is answering and updates the next time they open the list. Low priority questions stay available. Changing priority leaves answers and publication dates alone. Joining duplicates and linking proposals keep the existing question’s priority.

When both statements are on **Top**, the refinement follows its original. Priority and popularity order the refinements of the same statement. A refinement can have refinements of its own. If the original is outside the list, each refinement takes its usual place. Search and other sorts keep their own order.

```mermaid
flowchart TD
  all["Admission to museums should be free."]
  all --> sundays["Museums should offer free admission on Sundays."]
  all --> children["Museums should offer free admission to children."]
  sundays --> first["Museums should offer free admission on the first Sunday of each month."]
```

### Public proposals

Once the account owns the handle, set `PROPOSAL_DID` to the permanent DID of `@cohere.fyi`. Check it against the account and [set up review](#review-submissions) before enabling proposals. Without `PROPOSAL_DID` the form allows drafting only. The former `NEW_QUESTIONS` setting no longer enables direct submissions.

- **Propose on Bluesky** with a new top-level post starting with a real mention of `@cohere.fyi`, followed by `#proposal` and a short statement (8–140 characters, no links). The stream checks the mention and tag annotations. It starts with new posts and resumes from the last saved time after a restart, within the stream’s retention window.
- **Refine a statement** by leaving a blank line after your new wording and putting the original’s `https://cohere.fyi/q/…` link on the last line. Cohere includes it for you when you choose _Propose a refinement_. The link stays out of the wording. As with any public post linking to a question, it can also appear in the conversation there.
- **Propose here** from the navigation or a topic feed. The preview includes a link to the selected subtopic on its own last line. The link stays out of the statement. Open the draft in Bluesky to publish there, or post from Cohere. Choose Connect Bluesky for a separate OAuth grant for creating posts, adding and removing likes, and reading your likes on the displayed posts. This grant lives only in server memory, tied to your browser session. It expires within an hour, at server restart, or when you disconnect or sign out. Use one instance or sticky sessions for this flow. Replies are actual public Bluesky posts. Ordinary answers never go to Bluesky.
- **After [review](#review-submissions)**, look under Proposals → Integrated or choose **Show proposals** on the question. Editing the original post removes attribution to the old version, and deleting it removes its thread. The question and votes stay. Reporting and hiding posts works as in Conversations.
- **Reply as the site** by optionally setting `PROPOSAL_APP_PASSWORD` to an app password for that dedicated Bluesky-hosted account in the service’s secret settings. Never put it in a file or use a personal account. This enables an unchecked option during review. When selected, each source receives a public reply with a link after the decision commits. A spicy question gets a link without the words. A failed send retries with the same post key, up to six attempts in a day. Check `proposal_notices` for pending replies (non-null `due`). Nothing goes out when this setting is absent, on HTTP, or with a simulated Bluesky.
- **Try locally** with `PROPOSAL_DID=did:plc:aaaaaaaaaaaaaaaaaaaaaaaa REVIEW_KEY=at-least-twenty-characters npm run demo`. Only use the demo’s simulated account flow. The separate “Open Bluesky” links point to the real site.

### Conversations

- **You only have to look at what people report.** Whoever does that does not see the post here any more. Once three people have, nobody else does, until you have decided under `/review` whether it stays. What fewer people have reported waits for you there as well, but everybody else can still see it. If you keep a post, it stays, however many people report it after that, unless its writer changes it. If you remove it, nobody sees it here any more. If a thread begins with it, all the replies go as well. You can also keep its writer out: everything they have posted goes, and nothing by them shows up any more. On Bluesky, all of that stays as it is.
- **Take one down that nobody has reported**: in Railway, open the Postgres service, then Data, then `posts`. Its `uri` ends like its address on Bluesky. Change its `status` to `hidden`.
- **Change your mind**: put the `status` of a post back to `live`. To let somebody in again, delete their row in `kept_out` as well.
- **One person cannot fill the site.** No more than 50 posts a day by the same person show up here. From here, nobody can write more than 5 posts a minute or 30 an hour, and nothing that would not show up.
- **Whether people can write from here is up to you.** Set `POSTING_KEY` and they can, at the site's own address. Take it away and nobody can any more. What people have allowed stays locked in the database until the key is back, except for whoever deletes everything or is taken out: theirs goes. But Bluesky does not hear that it is over, because telling it takes the key. Keep the key for good: with another one, everybody is asked again. The site can only write posts for people. To change or delete one, they go to Bluesky. Whoever you keep out cannot write from here either.
- **If the server has been away**, it goes on where it stopped. Bluesky's stream only goes back about a day and a half, so whatever was posted before that is missing here.
- **Bluesky expects a way to reach you** from every site that shows what people post there, so set `CONTACT`, as above.

### People

- **They sign in with Bluesky**, and the only thing that needs from you is a fixed address with https, because Bluesky sends people back there. On Railway the server knows its domain by itself, but only until you rename it: Railway goes on telling it the old name, and then nobody can sign in. After that, or if you use a domain of your own, set `PUBLIC_URL` to it. If the site had another address before, keep that one and name it in `OTHER_URLS`: whoever comes there is sent on, the links to questions that people have posted on Bluesky stay good, and everybody signs in once more at the new address, where their answers wait for them. A browser that still keeps something of its own under the old address stays there until that is dealt with: an answer that was not sent yet, a question that was turned down, or answers from before there were accounts. Whoever is signed out there can sign in there to send it, because signing in works under each of these addresses, and ends where it began. To Bluesky each of them is a site of its own, so it may ask people for their yes once for each. Being signed in under one of them counts there only, and ends when the page moves on to the site’s own address, where it tells people to sign in once more. Nobody can post from the other addresses: that only works at `PUBLIC_URL`.
- **The rest looks after itself.** Once an hour the server asks Bluesky for everybody's name and picture, and for whom they follow if that has changed. Whoever has left Bluesky, or is hidden there, disappears here as well, together with their name on questions. If they have deleted their account, their answers are deleted 30 days later. If they are still signed in here and keep visiting, that waits until 30 days after their last visit. If they have only deactivated it, or if Bluesky has suspended or hidden them, their answers wait for them, however long that takes. Whoever has no valid handle is shown with their DID, because the last one may belong to somebody else by now.
- **Take somebody out**: in Railway, open the Postgres service, then Data, then `users`, and delete their row. All their answers go with it, and within a minute or two the site gives back what it was allowed to post for them. Nothing keeps them from signing in again, but then they begin from zero. What they post on Bluesky is another matter: see above. Do the same if somebody who cannot sign in any more asks you to delete everything, once you are sure that it is them.
- **Answers from before there were accounts** stay in the totals and belong to nobody. Whoever comes back with the browser that they gave them in can take them over or delete them.
- **There is one secret in the database**, in the table `secrets`: the key with which the site shows Bluesky that it is itself. It is made the first time that somebody signs in. If a copy of the database gets into the wrong hands, delete that row and restart the server, and it makes a new one. Nobody is signed out by that, but whoever has let the site post for them has to allow it once more. What they have allowed is in the table `posting`, locked with `POSTING_KEY`. So a copy of the database is of no use for posting without that key, and the key is of none without the database. If somebody has got both, do the same, and set a new `POSTING_KEY` as well. It can take a while until Bluesky stops taking what they have.
- **Begin from zero**, say after trying it out with friends. This deletes all people with everything they have answered, and keeps the questions and what people say about them on Bluesky. Open pages clear themselves with the next answer or visit, and everybody has to sign in again.

  ```sh
  railway connect Postgres    # needs psql, and an SSH key that it registers the first time
  ```

  ```sql
  delete from users;
  ```

### Settings

| Variable                | Default                |                                                                                                                                                                  |
| ----------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | none                   | Postgres 14 or newer                                                                                                                                             |
| `REVIEWER_DIDS`         | none                   | Only these signed-in accounts can review questions, proposals and reported posts. Separate DIDs with commas or spaces                                            |
| `REVIEW_KEY`            | none                   | Opens `/review` without sign-in only when `REVIEWER_DIDS` is empty. At least 20 characters, as from `openssl rand -hex 16`                                       |
| `PROPOSAL_DID`          | none                   | DID of the account accepting public proposals                                                                                                                    |
| `PROPOSAL_APP_PASSWORD` | none                   | Optional secret enabling reviewer-approved replies from that account                                                                                             |
| `PUBLIC_URL`            | on Railway, its domain | Where people find the site, like `https://example.com`. Bluesky sends them back there                                                                            |
| `OTHER_URLS`            | none                   | Other addresses that lead to the site, with spaces between them: the same with `www`, or the one it had before. Whoever signs in at one of them comes back to it |
| `CONTACT`               | none                   | An email address that everybody can see on the site                                                                                                              |
| `POSTING_KEY`           | none                   | Lets people post on Bluesky from the pages of questions. 64 hex characters, as from `openssl rand -hex 32`. Keep it for good                                     |
| `PORT`                  | `3000`                 | Railway sets it                                                                                                                                                  |
| `BEHIND_PROXY`          | on for Railway         | `1` if a proxy sets `X-Real-IP` and `X-Forwarded-Proto`                                                                                                          |
| `BLUESKY_API`           | none                   | For development: something that plays Bluesky, as in `npm run demo`. **There, anybody can be anybody**                                                           |

## Host it on Railway

[`.railway/railway.ts`](.railway/railway.ts) describes the whole setup: the server, the database, its archive, and a deploy for every push to `main` that passes the tests.

For a copy of your own, fork this repository, switch on Actions in the fork (Railway waits for the tests), and put the fork's name in that file. Then, with the [Railway CLI](https://docs.railway.com/cli) and access to the fork for Railway's GitHub app:

```sh
npm install
railway login
railway init --name cohere
railway add --database postgres
railway postgres pitr enable --service Postgres
railway postgres pitr schedule set --daily --weekly --monthly --service Postgres
railway config plan     # should add the cohere service, and nothing else
railway config apply
railway domain --service cohere
```

Under Variables in the `cohere` service, set [`REVIEWER_DIDS` or `REVIEW_KEY`](#review-submissions) so somebody can approve questions and handle reported posts. Applying the change starts the server again. Only then does it know its new domain, without which nobody can sign in.

To let people post on Bluesky from the site, give it a key for that as well. Set it once and leave it, because whatever people have allowed is locked with it:

```sh
railway variable set "POSTING_KEY=$(openssl rand -hex 32)" --service cohere
```

It runs anywhere else that takes a Dockerfile and has a Postgres. The server brings the database up to date and adds the starter questions every time it starts.

To see whether the live site works with real browsers, start the [Live](https://github.com/crs48/cohere/actions/workflows/live.yml) workflow on GitHub. It reads some questions, with a connection and without one. It cannot sign in, because that takes a real account, so try that part yourself.

### Backups

- **Snapshots**: daily (kept for 6 days), weekly (a month) and monthly (3 months). To restore one, open Backups in the Postgres service.
- **Point-in-time recovery**: back to any moment in the last four weeks, up to about a minute ago.

To go back to an earlier moment, make a copy of the database as it was then. That takes a minute or two, and the original stays as it is:

```sh
railway postgres pitr restore --service Postgres --at "2027-01-15T09:30:00Z" --new-service-name Postgres-restored
```

Have a look at the copy, under Data. If it is what you want, there is one thing to do first. **Everybody who has deleted their answers since then is back in it**, with their name. Nor does it know who has signed in for the first time since then, or which questions you have approved. It would refuse the answers of those people and to those questions, and then browsers would forget them, too. The old database knows all of that. Ask it with `railway connect Postgres`, from the folder of this project and with the same moment as above:

```
\set since '2027-01-15T09:30:00Z'
\i scripts/since.sql
```

That writes `since-then.sql`, a file for the copy. If you go back because people were deleted by mistake, take out its first line, or they are deleted from the copy as well. Connect with `railway connect Postgres-restored`. The first three commands add any missing columns for questions on older copies. After the last command, delete `since-then.sql` because it says who is here.

```
\i migrations/0011_spicy.sql
\i migrations/0015_question_priority.sql
\i migrations/0016_refinements.sql
\i since-then.sql
```

Now let the site use the copy, and give it backups of its own:

```sh
railway variable set 'DATABASE_URL=${{Postgres-restored.DATABASE_URL}}' --service cohere
railway postgres pitr enable --service Postgres-restored
railway postgres pitr schedule set --daily --weekly --monthly --service Postgres-restored
```

Browsers notice by themselves that the database has changed. They download a fresh copy, and send back any answers and questions of their own that the backup did not have yet. Some things nobody can make up for. Questions that you have declined or joined since then wait again, and those that you have taken down are back. Whoever has signed in since then has to do it once more, and whoever has let the site post for them since then, or has posted from here, may be asked for that again. (What people have said on Bluesky is still there. Where to find it comes along in `since-then.sql`, and what you have removed since then stays away.)

Then bring `.railway/railway.ts` up to date. **Do not skip this**: the old file does not know the new database, so the next `railway config apply` would delete it and send the site back to the old one.

```sh
railway config pull --force --variables=managed
railway config plan     # should find nothing to do
```

If the plan wants to drop the backup schedules, add them to the file, where `Postgres-restored` mounts its volume: `{ ...postgresRestored, backupSchedules: ["DAILY", "WEEKLY", "MONTHLY"] }`.

## License

[MIT](LICENSE), © 2026 Christopher Smothers. Use it, change it, host your own.
