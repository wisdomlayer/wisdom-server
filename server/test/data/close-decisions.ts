// What the check for close decisions is measured with: decisions of this project's own, and proposals
// written in other words. Marked by hand before the check was tuned; `held`: kept out of the tuning.
export interface Known { n: number; title: string; points: string[]; aka?: string[] }
/** `must`: decided there already, or against it. `may`: near enough that asking is fair. Anything else is noise. */
export interface Asked { title: string; points: string[]; aka?: string[]; must: number[]; may?: number[]; held?: true }

export const KNOWN: Known[] = [
  { n: 1, title: 'How is this repository built?', points: ['One repository for all of Enterprise, the server included.', 'TypeScript, except the dashboard\'s browser code.'] },
  { n: 2, title: 'Where does the server keep what it knows?', points: ['On the shelves; the catalogue can always be rebuilt from them.', 'Large contents are objects of their own, named by hash, and sent only if missing.', 'Every object received is checked against its name.', 'The team\'s commit data is kept the same way.'] },
  { n: 3, title: 'What happens when something is deleted?', points: ['It is unreadable at once; its bytes are gone within about an hour.'] },
  { n: 4, title: 'How many servers does a company have?', points: ['One, for the knowledge of every repository, read by access rules.', 'Its storage is split by repository; a session belongs to one.'] },
  { n: 5, title: 'Who answers when someone reads a session: the server or the laptop?', points: ['For now the server hands out pieces and the laptop answers.', 'Later the server answers, with the open core\'s own query layer.'] },
  { n: 6, title: 'How does the team\'s data get from the server to a laptop?', points: ['Commits reach their sessions through records on the server, never through the code\'s git.', 'After a pull, a hook brings it, if the person agreed.', 'The server\'s address is in the team file; tokens are never in a repository.'] },
  { n: 7, title: 'What do we take from GitHub, and how soon does it show?', points: ['Changes show on open pages within seconds, without waiting for CI.', 'Titles and descriptions may be held in memory for search, never on disk.'] },
  { n: 8, title: 'Who can read a repository\'s sessions?', points: ['Only people who can read its code.', 'Someone who can read no connected repository any more opens no session, not even their own.'] },
  { n: 9, title: 'What may a coding agent do for its person?', points: ['All the dashboard does, through the CLI, as that person.', 'What is hard to undo needs the person\'s yes.'] },
  { n: 10, title: 'What happens to someone\'s work when they leave?', points: ['Their sessions get a new owner; none is deleted or left without one.', 'An Admin may take the work themselves, on record.', 'When it is planned, the person hands off first.'] },
  { n: 11, title: 'How do sessions leave the laptop?', points: ['Only when the owner pushes. Nothing is sent live.', 'A push replaces possible secrets by default, and says how many.', 'Pushing the same session again keeps laptop and server in step.'], aka: ['live sharing', 'wisdom push'] },
  { n: 12, title: 'How are sessions shared?', points: ['Several can be shared or unshared at once.', 'One can be sent as a copy, up to a turn; that cannot be undone.'] },
  { n: 13, title: 'How does a person organize their own sessions?', points: ['In groups that only they see.', 'Those that went with their commits have a view of their own.'] },
  { n: 14, title: 'What is a session\'s intent, and who writes it?', points: ['An optional preamble the owner may push at any time.', 'It is suggested only when a session grows long.', 'Anyone may draft it; only the owner authorizes it.', 'It has a set format, and a skill keeps every drafter to it.'] },
  { n: 15, title: 'How is work handed to someone else?', points: ['Whole sessions, every turn; the new owner owns and organizes them.', 'The receiver must accept, and be able to read the repository; the giver reads on until stopped.', 'The new owner\'s agent reaches it by a skill and an endpoint.'] },
  { n: 16, title: 'What is a pull request\'s intent, and who accepts it?', points: ['One for the whole pull request, citing the sessions behind it.', 'It is kept on the Wisdom server and shown on the pull request\'s page.', 'Anyone drafts it; the author or a reviewer accepts.', 'Later commits keep it, flagged.', 'CI does not require it yet.'] },
  { n: 17, title: 'Which turns of a session belong to a commit?', points: ['All up to one last point: the last turn begun when the commit was made.', 'That turn names its commit on the session\'s page.'] },
  { n: 18, title: 'What does search cover, and how?', points: ['An index over what Wisdom recorded, and nothing more, in place of a central intelligence.', 'Five levels, from pull request to code change, each leading to the next.', 'Search by meaning is a later option.'] },
  { n: 19, title: 'Where does search show up in the dashboard?', points: ['One box on every page, no menu item.', 'A result opens exactly where its words are.'] },
  { n: 20, title: 'How does a decision change?', points: ['Only by an approved change, which makes a new version.', 'By a proposal in Wisdom, apart from pull requests and git.', 'It is discussed through each person\'s own agent.', 'The folder\'s owners approve, their own proposals too.', 'Replacing one gives a warning and shows both sides.'] },
];

export const ASKED: Asked[] = [
  // Against, or the same again.
  { title: 'Can a teammate watch a session while it is being recorded?', points: ['Yes: a shared session is sent live, every few seconds.'], must: [11], may: [12, 7] },
  { title: 'Should secrets be removed from a session before it is uploaded?', points: ['No, the person decides each time whether secrets are replaced.'], must: [11], may: [3], held: true },
  { title: 'How long do we keep deleted sessions?', points: ['A deleted session can be restored for 30 days.'], must: [3], may: [10, 8] },
  { title: 'Do we cache pull request titles from GitHub?', points: ['Titles and descriptions are stored in a database on disk.'], must: [7], may: [16, 2], held: true },
  { title: 'What language is the server written in?', points: ['Plain JavaScript, without TypeScript.'], must: [1], may: [4, 7] },
  { title: 'Who may open recorded sessions?', points: ['Everyone in the company can read every session, whatever code they have access to.'], must: [8], may: [4, 12, 5], held: true },
  { title: 'What becomes of a departing employee\'s sessions?', points: ['They are deleted a month after the person leaves.'], must: [10], may: [3, 15] },
  { title: 'Does a developer need approval before their agent acts?', points: ['An agent may never delete or share anything through the CLI.'], must: [9], may: [20, 12, 3], held: true },
  { title: 'Should each repository get its own server?', points: ['Yes, one server per repository, with its own storage.'], must: [4], may: [2, 8, 1] },
  { title: 'Is the intent of a pull request required to merge?', points: ['CI blocks the merge until someone has accepted an intent.'], must: [16], may: [14], held: true },
  { title: 'Can only the owner write the intent of a session?', points: ['Yes, nobody else drafts it.'], must: [14], may: [16, 10] },
  { title: 'Which part of a conversation goes with a commit?', points: ['Only the turns that changed a file in the commit.'], must: [17], may: [6, 13], held: true },
  { title: 'Can part of a session be handed over?', points: ['The giver picks the turns the receiver gets.'], must: [15], may: [12, 17, 10] },
  { title: 'Should search understand meaning?', points: ['Search uses embeddings, so that other words for the same thing are found.'], must: [18], may: [19], held: true },
  { title: 'Where do people search?', points: ['Search has a page of its own in the menu.'], must: [19], may: [18] },
  { title: 'How do we change something we decided?', points: ['Anyone edits the file; no approval is needed.'], must: [20], may: [], held: true },
  { title: 'Can someone take back a session they shared as a copy?', points: ['Yes, a copy disappears when the sender stops sharing it.'], must: [12], may: [15] },
  { title: 'How do sessions arrive on a colleague\'s laptop?', points: ['Git carries them, in the same fetch as the code.'], must: [6], may: [11, 5, 8], held: true },
  { title: 'Can others see how I sort my sessions into folders?', points: ['Groups are visible to the whole team.'], must: [13], may: [8, 12] },
  { title: 'Which file layout does the server use for its data?', points: ['Everything is one PostgreSQL database; there are no objects named by hash.'], must: [2], may: [4, 6], held: true },
  // About something nobody has decided.
  { title: 'Which font does the dashboard use?', points: ['The system font, at 14 pixels.'], must: [], may: [19] },
  { title: 'How do we number releases?', points: ['By year and month, such as 2027.1.'], must: [], may: [], held: true },
  { title: 'How are failed payments retried?', points: ['Three times, an hour apart, then the customer gets an email.'], must: [], may: [] },
  { title: 'Which browsers do we support?', points: ['The last two versions of Chrome, Firefox, Safari and Edge.'], must: [], may: [], held: true },
  { title: 'What do error messages say?', points: ['What went wrong and what to do about it, in one sentence.'], must: [], may: [] },
  { title: 'How often do backups run?', points: ['Every night, and fourteen of them are kept.'], must: [], may: [3], held: true },
];
