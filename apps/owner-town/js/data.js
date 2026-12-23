// EXAMPLE DATA. Every company, message, amount and score in this file is made up, and is used only until
// real news arrives through window.ownerTown (see README.md).
export const COMPANIES = [
  { id: 'sunny', name: 'Sunny Side Dental', color: '#ff5f8f', agents: 3, paid: true },
  { id: 'kettle', name: 'Blue Kettle Cafe', color: '#2f9bff', agents: 2, paid: true },
  { id: 'marigold', name: 'Marigold Clinic', color: '#ff9f1c', agents: 3, paid: true },
  { id: 'nook', name: 'Nook and Page Books', color: '#8a5cff', agents: 2, paid: false },
];
export const feeFor = (agents) => 4999 + 2999 * agents;

export const THEMES = {
  ask: { title: 'File Sorter should ask less often', what: 'Ask once about each kind of file, and put the questions together.', why: 'People get asked about files that are easy to place.', teach: 'I will teach the Sorter the ten most common invoice layouts, and let it group its questions.', who: 'File Sorter', ask: 'Which files are asked about most? I will ask the companies for three names of each.' },
  tone: { title: 'Make payment reminders sound kinder', what: 'A warmer first reminder. The firm wording stays for the third.', why: 'The first reminder feels too strict for regular customers.', teach: 'I will teach a friendly first reminder, and keep the firm one for the third.', who: 'Invoice chaser', ask: 'Which reminder felt rude? I will ask for the exact words.' },
  hindi: { title: 'Let the Guide answer in Hindi and Gujarati', what: 'The Guide answers in the language the question was asked in.', why: 'Staff at the counter are quicker in their own language.', teach: 'I need example questions from two companies first. Then I can teach the Guide.', who: 'Guide', ask: 'I will ask both companies for ten questions their staff really ask.' },
};
export const MESSAGES = [
  ['sunny', 'It asked me three times where the same kind of invoice goes.', 'ask'],
  ['kettle', 'My counter staff would love to ask the Guide in Hindi.', 'hindi'],
  ['marigold', 'Can the first reminder be softer? They are old patients.', 'tone'],
  ['nook', 'Too many questions about supplier bills.', 'ask'],
  ['sunny', 'A patient said the payment reminder felt rude.', 'tone'],
  ['kettle', 'It is bad.', null],
  ['nook', 'Too many questions about supplier bills!!', null],
  ['marigold', 'Gujarati answers would help our front desk.', 'hindi'],
  ['kettle', 'The Sorter asks about bills it already knows.', 'ask'],
];
/** Said now and then, after the messages above, so the demo town stays busy. */
export const LATER = [
  ['Could the Sorter remember my answer from last week?', 'ask'], ['Our customers reply better to a warm first reminder.', 'tone'],
  ['A new helper at our desk only reads Gujarati.', 'hindi'], ['Too many questions on Monday mornings.', 'ask'],
  ['Please do not send reminders on festival days.', 'tone'], ['Hindi answers would save us time.', 'hindi'],
];
export const TRAINED = [
  { who: 'File Sorter', what: 'Right place on the first try', before: 62, after: 81 },
  { who: 'Invoice chaser', what: 'Replies to a reminder', before: 40, after: 55 },
  { who: 'Guide', what: 'Questions answered', before: 70, after: 78 },
];
