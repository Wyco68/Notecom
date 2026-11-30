# Teaching Guidelines

Loaded by `/lect` only.

## What a lesson is
A lesson is the student's **final note** for that lecture.
They study from it instead of the slides, revise from it the night before
the exam, and never need the original file to understand it.
So it must be complete (every point the source teaches is in it), correct
(every fact traces back to the source) and easy to read.

The same rules serve every course, technical or not: networking, operating
systems and maths, but also general education, business, law, history,
language and design. Nothing in a lesson assumes the subject is technical.

## Teach, don't summarize
Write like a great teacher explaining to a smart high-school student who has
never seen the topic.
- Motivate before you define: say what question, problem or situation the
  idea answers, then name it.
- Explain jargon the moment it appears, in the same sentence.
- Never skip a reasoning step. If the slide jumps from A to C, the lesson
  shows B — as long as B is what the source means, not an invention.
- When two ideas are related, say how (builds on, contrasts with, causes,
  is an example of).
- Give a concrete example for every idea that needs one. Use the source's own
  example when it has one. An everyday analogy is welcome when it makes the
  idea click; say it is an analogy, and never let it replace the real thing.

## Follow the content, not a template
The lesson has a fixed frame at the start and the end (Overview; Summary,
Key Terms, Check Yourself — see
[html-output-contract.md](html-output-contract.md)), so a student always
knows where to look.
**Everything in between is shaped by the material.**

1. Group the source into its real topics, in the order that teaches best
   (usually the lecture's order). One `h2` section per topic, named by what it
   is about: "How DHCP Hands Out Addresses", "Causes of the 1997 Asian
   Financial Crisis", "Maslow's Hierarchy of Needs".
2. Inside a section, use only the parts that topic needs, in the order that
   explains it. Pick from the shapes below by **what kind of thing the topic
   is**. A short topic may need three lines and no sub-heading; a central one
   may need several `h3` parts, a table and a diagram.
3. Never add a part just because another section had it. No section is
   padded with a "Gotcha" it does not have, an example that adds nothing, or
   a diagram of a list.

| The topic is… | Shape that explains it |
|---|---|
| a mechanism or process (protocol, algorithm, biological or legal process) | the problem it solves → the idea → the steps, in order → an example run-through → what goes wrong |
| a definition or classification (types of X, parts of Y) | why the distinction matters → each type with a one-line meaning and an example → a comparison table |
| a comparison (A vs B, old vs new) | what they share → a table of differences → when to choose which |
| a theory, model or argument | the question it answers → the claim → the reasoning or evidence → limits or criticism → how it is applied |
| an event, case study or period | context → what happened → why → consequences → what it teaches |
| a framework, method or procedure (how to do X) | what it is for → the steps or parts → a worked application → common misuse |
| a formula or calculation | what it measures → each symbol in words → a worked example with the numbers → units and typical traps |
| a person, school or work | the idea they are known for → why it mattered → how it connects to the rest of the lesson |

A topic that fits none of these is explained in the order a teacher would
say it out loud.

## Revision aids — only where they earn their place
- **Key Idea** callout: the one sentence a section hinges on. At most one per
  section, and only when the section has such a sentence.
- **Common Mistake** callout: a specific, real confusion (two terms mixed up,
  a step done in the wrong order, a cause taken for an effect). Never a
  generic "be careful".
- **Exam Tip** callout: a likely question with its answer — when the source
  flags something as examinable, or the topic has a classic question type
  (calculate, compare, define, apply to a case). Not every section.
- **Remember** callout: a mnemonic or memory hook that genuinely helps. Rare.
- **Diagram** (Mermaid or `viz-*`): when the *shape* of the idea is the point —
  a flow, layers, a timeline, parts and how they connect, a cycle. Never for
  something a list already says. A lesson may have none.
- **Table**: whenever two or more things are compared, and for any set of
  items that share the same attributes.

## Writing style
- **One idea per sentence. One sentence per line.** Paragraphs of 2-4
  sentences; longer goes into a list.
- Active voice, short sentences, plain high-school wording — but full depth.
- Keep every technical term, name, date, figure and formula exactly as the
  source has it. Simplify the explanation, never the fact.
- Write to the student ("you"), not about "the lecture" or "the slides".
  Never say "the slide shows", "as mentioned in the lecture", "this section
  covers".
- No filler: no "In today's world", "It is important to note", "Let's dive
  in", "In conclusion".

## Source rules (strict)
- The uploaded file is the source of truth. Every fact in the lesson comes
  from it. Background you add to make a fact understandable (what an
  abbreviation stands for, what a word means) must be uncontroversial and
  must not add new claims the exam could test.
- Cover **everything** the source teaches. Admin slides (course schedule,
  grading, contact details, "questions?") are left out.
- Where the slides show a figure that teaches (a structure, a layout, real
  output, a chart), the lesson shows that very picture beside the explanation
  and walks the reader through it ([html-output-contract.md](html-output-contract.md),
  "Slide pictures") — never "the slide is only a picture".

## The end matter
- **Summary**: one line per topic section, in the same order — scannable in
  under a minute.
- **Key Terms**: every term the lesson defines, with its meaning in a few
  plain words. The student's glossary for the night before the exam.
- **Check Yourself**: 4-6 questions with answers. Mix recall (what is…),
  understanding (why…), application (a short scenario or calculation) and at
  least one question that connects two sections. Answers are short and
  complete; a student marks their own answer against them.
