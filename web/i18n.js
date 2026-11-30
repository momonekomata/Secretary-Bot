// The app's own labels in English and Thai (the bot decides the language, from the user's preferences).
const STRINGS = {
  today: ['Today', 'วันนี้'],
  plan: ['Plan', 'แผน'],
  learn: ['Learn', 'เรียน'],
  health: ['Health', 'สุขภาพ'],
  money: ['Money', 'การเงิน'],
  chat: ['Chat', 'แชท'],
  runa: ['Runa', 'Runa'],
  settings: ['Settings', 'ตั้งค่า'],
  refresh: ['Refresh', 'รีเฟรช'],
  goodMorning: ['Good morning', 'อรุณสวัสดิ์'],
  goodAfternoon: ['Good afternoon', 'สวัสดีตอนบ่าย'],
  goodEvening: ['Good evening', 'สวัสดีตอนเย็น'],
  goodNight: ['Still up?', 'ยังไม่นอนอีกเหรอ'],
  reminders: ['Reminders', 'การแจ้งเตือน'],
  noReminders: ['Nothing to remember today.', 'วันนี้ไม่มีอะไรต้องเตือน'],
  done: ['Done', 'ทำแล้ว'],
  doneToday: ['✓ Done today', '✓ วันนี้ทำแล้ว'],
  marked: ['Noted ✓', 'บันทึกแล้ว ✓'],
  food: ['Calories', 'แคลอรี่'],
  nothingEaten: ['Nothing logged yet. Tell Runa what you ate.', 'ยังไม่มีบันทึก บอก Runa ได้เลยว่ากินอะไร'],
  ofTarget: ['of {n} kcal', 'จาก {n} kcal'],
  noTarget: ['Set your profile for a target (/bmi).', 'ตั้งข้อมูลร่างกายเพื่อดูเป้าหมาย (/bmi)'],
  over: ['Over by {n}', 'เกิน {n}'],
  left: ['{n} left', 'เหลือ {n}'],
  macros: ['P {p} g · C {c} g · F {f} g', 'โปรตีน {p} g · คาร์บ {c} g · ไขมัน {f} g'],
  fasting: ['Fasting', 'การอดอาหาร'],
  fastingFor: ['{h} h fasting', 'อดมา {h} ชม.'],
  eatingSince: ['Eating window since {t}', 'ช่วงกินตั้งแต่ {t}'],
  fastingUnknown: ['No recent meals logged.', 'ยังไม่มีบันทึกมื้ออาหารล่าสุด'],
  goal: ['goal {h} h', 'เป้า {h} ชม.'],
  reached: ['Goal reached', 'ถึงเป้าแล้ว'],
  streak: ['🔥 {n}-day streak', '🔥 ต่อเนื่อง {n} วัน'],
  spending: ['Spending', 'รายจ่าย'],
  todaySpent: ['today', 'วันนี้'],
  thisMonth: ['{label}: {n}', '{label}: {n}'],
  ofBudget: ['of {n}', 'จาก {n}'],
  overBudget: ['Over budget', 'เกินงบ'],
  nearBudget: ['Near the budget', 'ใกล้ถึงงบ'],
  noMoney: ['No spending logged yet.', 'ยังไม่มีรายการใช้จ่าย'],
  lessons: ['Lessons', 'บทเรียน'],
  quizDue: ['{n} due for a quiz', 'ถึงเวลาทดสอบ {n} บท'],
  dueLabel: ['due for a quiz', 'บท ถึงเวลาทดสอบ'],
  noQuiz: ['No quiz due today.', 'วันนี้ไม่มีบทที่ต้องทดสอบ'],
  noLessons: ['No lessons yet: ask Runa to teach you something.', 'ยังไม่มีบทเรียน ขอให้ Runa สอนอะไรก็ได้'],
  wanikani: ['WaniKani', 'WaniKani'],
  reviews: ['reviews', 'รีวิว'],
  lessonsWk: ['{n} lessons · level {l}', 'บทเรียน {n} · เลเวล {l}'],
  weather: ['Weather', 'อากาศ'],
  rain: ['rain {n}%', 'ฝน {n}%'],
  calendar: ['Calendar', 'ปฏิทิน'],
  noEvents: ['Nothing on the calendar today.', 'วันนี้ไม่มีนัด'],
  allDay: ['all day', 'ทั้งวัน'],
  signinTitle: ['Sign in to Runa', 'เข้าสู่ระบบ Runa'],
  signinText: [
    'Send /app to Runa in Telegram, then tap "Sign in on this device". In Telegram itself, tap "Open Runa" instead.',
    'ส่ง /app ถึง Runa ใน Telegram แล้วแตะ "เข้าสู่ระบบบนอุปกรณ์นี้" ถ้าอยู่ใน Telegram ให้แตะ "เปิด Runa" แทน',
  ],
  offline: ["You're offline: showing what Runa last sent.", 'ออฟไลน์อยู่: แสดงข้อมูลล่าสุดที่มี'],
  error: ['Something went wrong.', 'เกิดข้อผิดพลาด'],
  soonTitle: ['Coming soon', 'เร็วๆ นี้'],
  soonText: ['This screen is on its way. Meanwhile, ask Runa in the chat.', 'หน้านี้กำลังมา ระหว่างนี้ถาม Runa ในแชทได้เลย'],
  aqi: ['AQI {n}', 'AQI {n}'],
  aqiGood: ['Good', 'ดี'],
  aqiModerate: ['Moderate', 'ปานกลาง'],
  aqiSensitive: ['Unhealthy for some', 'เริ่มมีผลต่อสุขภาพ'],
  aqiUnhealthy: ['Unhealthy', 'มีผลต่อสุขภาพ'],
};

let current = 'en';

export function setLang(l) {
  current = l === 'th' ? 'th' : 'en';
  document.documentElement.lang = current;
}

export const getLang = () => current;

/** A label, with {name} parts filled in. */
export function T(key, vars = {}) {
  const pair = STRINGS[key];
  let s = pair ? pair[current === 'th' ? 1 : 0] : key;
  for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}
