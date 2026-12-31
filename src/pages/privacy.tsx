import { Part, Policy, YouLink } from "@/components/policy"
import { usePosting } from "@/sync/client"

/** Keep this in step with what the site stores, shows and deletes. */
export function Privacy() {
  // Where nobody can write posts from here, there is nothing to say about it.
  const canPost = usePosting() !== "off"
  return (
    <Policy
      title="Privacy policy"
      intro="Cohere is a public site for people aged 18 or older. Here’s what someone opening your profile can see and what you can change."
    >
      <Part title="What others can see">
        <p>
          Anyone who signs in can find you under People, even if neither of you follows the other on Bluesky. They can
          see your Bluesky name, handle and picture, how many questions you’ve taken a side on and how much you agree.
          They can also see who joined most recently.
        </p>
        <p>
          Your profile shows which questions you agree or disagree with. Turning off spicy questions only hides them in
          this browser. Your answers to them stay public.
        </p>
        <p>
          New proposals are public posts from your Bluesky account. If you previously sent a question privately for
          review, we can show who asked it when we publish it. We leave your name off if you limit your Bluesky profile
          to signed-in viewers. People can copy or share what they see.
        </p>
        <p>
          People you follow on Bluesky and people who follow you can see your picture next to your answer once they
          answer the same question. It links to your profile. A pass adds to the total without showing your name. Once
          at least ten people take the same side, we can show a rounded percentage of how many care a lot.
        </p>
      </Part>
      <Part title="What we keep and why">
        <p>
          While you have an account, we save your answers, passes, when you answered, how much you care and what you
          want to revisit so you can pick up on another device. We keep questions you send in and reports you make for
          moderation.
        </p>
        <p>
          The people who run Cohere can see these records. Your profile leaves out passes, answer times, how much you
          care, reminders to revisit and reports. We record when you accepted the sign-in notice and which version you
          saw.
        </p>
      </Part>
      <Part title="What comes from Bluesky?">
        <p>
          Cohere is independent of Bluesky. Signing in lets us check who you are. It gives us no permission to post or
          read your messages. We refresh your public profile and who you follow to show comparisons. A block on Bluesky
          keeps you from seeing each other’s profiles and posts here. A new block can take a few minutes to reach us.
        </p>
        <p>
          A public post that links to a question, replies to a linked post or quotes it can appear here even if its
          author has never joined Cohere. The same goes for public proposals that tag @cohere.fyi with #proposal, their
          replies and quotes. We keep post addresses, authors, timing, version IDs, moderation decisions, counts and
          links to questions. We can reuse the words from Bluesky for up to a minute before checking again.
        </p>
      </Part>
      <Part title="What happens if I connect Bluesky?">
        <p>
          Connecting is optional. It lets us publish the proposals and replies you send, check your likes, and add or
          remove a like when you choose. These actions are public on Bluesky. We never turn your answers into posts.
        </p>
        <p>
          We keep this extra access in server memory for up to an hour. To end it on this device, sign out or choose
          “Disconnect Bluesky” under You. We keep a request number and post key so trying again won’t post twice. We
          clear those after a day when the next post is sent, or when you delete your account.
        </p>
        <p>
          Posts and likes stay on Bluesky until you remove them there. Removing a source post takes it off the proposal
          list. The question it inspired and people’s answers can stay.
        </p>
      </Part>
      {canPost && (
        <Part title="What happens if I post under a question?">
          <p>
            Posting or replying under a question takes a separate yes, apart from the one for proposals. Bluesky asks
            you for it the first time you send one. It lets us create posts in your name when you send them from here.
            We can’t read your messages, and we can’t change or delete a post.
          </p>
          <p>
            We keep that permission encrypted on our server until you take it back under <YouLink />, sign out
            everywhere or delete everything. For a day we also keep a note of which posts you sent, without their words,
            so none goes out twice.
          </p>
          <p>What you send is a public post on Bluesky. It stays there after you delete your Cohere account.</p>
        </Part>
      )}
      <Part title="What stays on my device?">
        <p>
          This tab saves drafts of posts and replies under questions. If you choose “Continue on Bluesky,” your draft
          and the question link go with you.
        </p>
        <p>
          A cookie lasting up to an hour helps complete sign-in. Two cookies keep you signed in for up to 400 days at a
          time. We renew them as you use Cohere.
        </p>
        <p>
          Your browser keeps preferences like the pepper setting and can remember your last handle. It also keeps
          questions, backgrounds, your answers and changes waiting to sync so you can use Cohere offline. On a shared
          device, let changes sync, sign out and clear this site’s data in the browser.
        </p>
      </Part>
      <Part title="Who else handles my data?">
        <p>
          We don’t sell your data, show ads or use tracking tools. Our hosting provider runs the site and stores the
          database and backups. We use your network address to limit abuse. Error logs can include the address of a page
          you opened.
        </p>
        <p>
          Bluesky sees your network address when your browser loads a profile picture. When you follow a link to another
          site, your browser can tell it you came from Cohere. We leave out which question you read.
        </p>
      </Part>
      <Part title="How do I change or delete something?">
        <p>
          You can change or take back any answer. To remove your account and answers from Cohere and its totals, go to{" "}
          <YouLink /> and choose <strong>Delete everything</strong>. Signing out alone keeps your account.
        </p>
        <p>
          Questions you sent privately stay without your name. We keep a coded record of the deletion so old browsers
          can clear their copies. Backups can hold earlier copies for up to three months. We can’t erase copies other
          people made.
        </p>
        <p>
          Deleting your Cohere account leaves your Bluesky posts in place. People who can see a proposal can still see
          your name on it, including when we credit it on a question. Delete the post on Bluesky to remove it here too.
        </p>
      </Part>
      <Part title="What if I leave Bluesky?">
        If your Bluesky profile is deactivated, suspended or hidden, we hide it here too, usually within an hour. We
        keep your account for your return. If you delete your Bluesky account, we remove your Cohere account 30 days
        after we notice or after your last signed-in visit here, whichever is later.
      </Part>
    </Policy>
  )
}
