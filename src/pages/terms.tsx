import { Part, Policy, YouLink } from "@/components/policy"

export function Terms() {
  return (
    <Policy
      title="Terms of Service"
      intro="Cohere is a place for people aged 18 or older to compare views in public. You can read questions before you sign in. By signing in, you agree to these terms."
    >
      <Part title="What am I putting my name on?">
        <p>
          Sign in with your own Bluesky account. Other people who sign in can see what you agree and disagree with,
          including spicy answers. When you pass, we count it without showing your name.
        </p>
        <p>A statement you propose can appear with your name on it. Leave out private details, even your own.</p>
      </Part>
      <Part title="What can I propose?">
        <p>
          Propose a statement people can honestly disagree about. Write it in your own words or get permission to share
          it.
        </p>
        <p>
          Challenge ideas without harassing people. Don’t threaten anyone, impersonate someone, share illegal material,
          send spam, rig the results or interfere with the site.
        </p>
      </Part>
      <Part title="What happens to a proposal?">
        Every new proposal starts with a public post on Bluesky. We may show it and its discussion here, combine it with
        other proposals, link to it from a question and reply with a link to that question. Liking a proposal helps
        people find it. Only answers on Cohere count toward the result.
      </Part>
      <Part title="Who owns what I write?">
        You keep your rights. You give us permission to store, edit and show your question on Cohere, including in
        shared links, and to count and display answers. A question can stay without your name after you delete your
        account so other people keep their answers.
      </Part>
      <Part title="How does moderation work?">
        <p>
          We can edit a question for clarity, combine it with another, decline it or take it down. If we change what you
          asked, we may ask you to answer again.
        </p>
        <p>
          You can report a Bluesky post here. We can hide a post or stop showing posts from its author on Cohere. That
          leaves the original on Bluesky, which is a separate service with its own rules.
        </p>
      </Part>
      <Part title="What can I rely on?">
        The totals describe the people who chose to answer. They can’t tell you what everyone thinks. AI writes the
        backgrounds and can get things wrong. Check the sources before relying on them. The site can change or go
        offline, so keep your own copy of anything important.
      </Part>
      <Part title="How do I leave?">
        Go to <YouLink /> to sign out or choose <strong>Delete everything</strong>. Deletion removes your account and
        answers. You can’t undo it. To remove a post you wrote on Bluesky, delete it there.
      </Part>
      <Part title="What if these terms change?">
        We’ll post changes on this page and update the date above. You can read the terms before you sign in again.
      </Part>
    </Policy>
  )
}
