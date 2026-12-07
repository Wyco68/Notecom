# Lesson Template

Loaded by `/lect` only. The rules are in
[teaching-guidelines.md](teaching-guidelines.md) (what to write) and
[html-output-contract.md](html-output-contract.md) (the markup the app
accepts). This file shows them put together.

## The frame
Square brackets are what you replace. Topic sections are shaped by their
content, so the middle of a real lesson looks different every time.

```html
<h1>[Title taken from the source]</h1>

<h2>Overview</h2>
<p>[What this lecture is about, in one sentence.]</p>
<p>[Why it matters to the student — where it shows up, what it lets them do.]</p>
<p>By the end of this note you can:</p>
<ul>
<li>[Explain / compare / calculate / apply … — one outcome per line]</li>
<li>[…]</li>
</ul>

<h2>[First topic, named by what it is about]</h2>
<p>[The question or problem it answers.]</p>
<p>[The idea in plain words, then the precise term in <strong>bold</strong>.]</p>
[…only the parts this topic needs: steps, a table, an example, a diagram, a picture, one callout or two…]

<h2>[Next topic]</h2>
[…]

<h2>Summary</h2>
<ul>
<li><strong>[Topic 1]:</strong> [the one line to remember]</li>
<li><strong>[Topic 2]:</strong> […]</li>
</ul>

<h2>Key Terms</h2>
<table>
<thead><tr><th>Term</th><th>Meaning</th></tr></thead>
<tbody>
<tr><td>[term]</td><td>[meaning in a few plain words]</td></tr>
</tbody>
</table>

<h2>Check Yourself</h2>
<p><strong>Q1.</strong> [A recall question.]</p>
<blockquote>Answer: [Short, complete answer.]</blockquote>
<p><strong>Q2.</strong> [A why question.]</p>
<blockquote>Answer: […]</blockquote>
<p><strong>Q3.</strong> [A short scenario or calculation to apply the idea to.]</p>
<blockquote>Answer: […]</blockquote>
<p><strong>Q4.</strong> [A question that connects two topics.]</p>
<blockquote>Answer: […]</blockquote>
```

## Two topic sections, two different shapes
These show how the middle adapts. They are excerpts, not a pattern to copy.

A **process** in a networking course — problem, steps, a diagram because the
order of messages is the point, and the one real trap:

```html
<h2>How DHCP Gives a Computer Its Address</h2>
<p>A laptop that joins a network has no IP address yet.</p>
<p>Typing one in by hand on every device would be slow and full of clashes.</p>
<p><strong>DHCP</strong> (Dynamic Host Configuration Protocol) hands out addresses automatically, in four messages.</p>
<ol>
<li><strong>Discover</strong>: the laptop broadcasts "is there a DHCP server here?"</li>
<li><strong>Offer</strong>: a server replies with a free address.</li>
<li><strong>Request</strong>: the laptop asks to use that address.</li>
<li><strong>Acknowledge</strong>: the server confirms, and the lease starts.</li>
</ol>
<div class="viz-process-flow">{"steps":["Discover","Offer","Request","Acknowledge"]}</div>
<p>Read it left to right: two broadcasts from the client, each answered by the server.</p>
<blockquote>Remember: DORA — Discover, Offer, Request, Acknowledge.</blockquote>
<blockquote>Common Mistake: the address is leased, not owned. When the lease runs out without renewal, the address goes back to the pool.</blockquote>
```

A **theory** in a management course — question, claim, how it is applied, its
limits, and a comparison table because two theories are set side by side:

```html
<h2>Herzberg's Two-Factor Theory</h2>
<p>Why does a pay rise stop complaints but not make people work harder?</p>
<p>Herzberg answered that satisfaction and dissatisfaction come from two different sets of causes.</p>
<h3>Hygiene Factors and Motivators</h3>
<ul>
<li><strong>Hygiene factors</strong> (pay, working conditions, company policy) prevent dissatisfaction when they are right.</li>
<li><strong>Motivators</strong> (achievement, recognition, the work itself) create satisfaction.</li>
</ul>
<blockquote>Key Idea: fixing a hygiene factor removes unhappiness; it does not create motivation.</blockquote>
<h3>Herzberg Compared with Maslow</h3>
<table>
<thead><tr><th></th><th>Maslow</th><th>Herzberg</th></tr></thead>
<tbody>
<tr><td>Structure</td><td>Five needs in a ladder</td><td>Two separate sets of factors</td></tr>
<tr><td>Pay</td><td>Meets lower needs</td><td>A hygiene factor only</td></tr>
</tbody>
</table>
<p>One criticism: the theory came from interviews with engineers and accountants, so it may not hold for every job.</p>
```
