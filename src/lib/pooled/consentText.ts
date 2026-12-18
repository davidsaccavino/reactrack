// The consent wording for pooled sharing, kept apart from the screen so it can
// be reviewed (and versioned with CONSENT_VERSION in sharing.ts) on its own.
// DRAFT: to be reviewed by a lawyer before sharing is switched on, in
// particular against Washington's My Health My Data Act (separate consent for
// collecting and for sharing consumer health data, the right to withdraw and to
// have it deleted), similar state laws, and the FTC Health Breach Notification Rule.

export const CONSENT_TITLE = 'Help ReacTrack give new users results sooner';

export const CONSENT_SECTIONS: { h: string; p: string[] }[] = [
  {
    h: 'What this is',
    p: [
      'Your results are still worked out on your phone, from your own logs, whether or not you join.',
      'If you agree, about once a week ReacTrack sends a short summary of your results to ReacTrack\'s server. Summaries from everyone who agrees are combined into starting guesses, such as how often milk turns out to be linked to stomach symptoms across people, or how long after eating symptoms usually start. Later versions of the app include those starting guesses, so new users get first results sooner.',
    ],
  },
  {
    h: 'What is sent',
    p: [
      'For each kind of symptom (stomach, skin, head, other): the food groups you eat often, such as "milk" or "gluten", and how strongly your logs link each one to that kind of symptom; how long after eating your symptoms usually start; and, where one was found, the amount of a food from which symptoms start.',
      'Every number is rounded, counts are given as ranges (for example "30 to 99 meals"), and a little random noise is added to each food\'s result. A random number made on your phone when you join goes with it, so a newer summary replaces your older one and so you can ask for it to be deleted.',
    ],
  },
  {
    h: 'What is never sent',
    p: [
      'Your meals, symptoms, dates or times, product names or barcodes, notes, allergy list, weight, calories, location, contacts, or anything with your name on it. ReacTrack has no account, so nothing ties the summary to one.',
    ],
  },
  {
    h: 'This is health information',
    p: [
      'The summary is about your health: which foods seem to give you symptoms. It doesn\'t name you, but someone who already knows a lot about what you eat and how you react could, in rare cases, recognise it as yours. The server also sees your phone\'s internet address when a summary arrives.',
    ],
  },
  {
    h: 'Who gets it',
    p: [
      'Only ReacTrack\'s developer, to build the starting guesses. Summaries are not sold, not used for ads, and not shared with anyone else. The starting guesses built into the app are totals over many people and describe nobody in particular.',
    ],
  },
  {
    h: 'Your choice',
    p: [
      'Saying no changes nothing about how the app works for you. You can stop at any time on this screen, and ask for what was already sent to be deleted. Only join if you are 18 or older.',
    ],
  },
];

export const CONSENT_AGREE = 'I agree to share summaries';
export const CONSENT_DECLINE = 'Not now';
