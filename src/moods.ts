import { t } from './i18n';

/**
 * Mood pictures: the user gives the character a picture per mood (happy, shy, sad…). When any are set, the AI ends
 * each reply with a hidden tag like [mood: shy]; the bot removes it and sends that mood's picture with the reply.
 */

/** Ready-made moods: [name, emoji, English label, Thai label]. Users can add their own names too. */
export const MOODS: [string, string, string, string][] = [
  ['happy', '😄', 'Happy', 'มีความสุข'],
  ['smile', '🙂', 'Smiling', 'ยิ้ม'],
  ['excited', '🤩', 'Excited', 'ตื่นเต้น'],
  ['love', '🥰', 'Loving', 'รักใคร่'],
  ['shy', '😳', 'Shy', 'เขิน'],
  ['playful', '😜', 'Playful', 'ขี้เล่น'],
  ['surprised', '😮', 'Surprised', 'ประหลาดใจ'],
  ['thinking', '🤔', 'Thinking', 'ครุ่นคิด'],
  ['serious', '😐', 'Serious', 'จริงจัง'],
  ['worried', '😟', 'Worried', 'กังวล'],
  ['sad', '😢', 'Sad', 'เศร้า'],
  ['crying', '😭', 'Crying', 'ร้องไห้'],
  ['angry', '😠', 'Pouting / angry', 'งอน / โกรธ'],
  ['sleepy', '😴', 'Sleepy', 'ง่วง'],
];

/** A mood name as stored: lower case, letters/digits/dashes, at most 20 characters. "" if unusable. */
export function cleanMood(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}-]/gu, '')
    .slice(0, 20);
}

export function moodLabel(name: string): string {
  const m = MOODS.find(([n]) => n === name);
  return m ? `${m[1]} ${t(m[2], m[3])}` : name;
}

/** The system prompt part: which moods exist and how to tag a reply. "" when no mood has a picture. */
export function moodInstruction(names: string[]): string {
  if (!names.length) return '';
  return (
    `You have a picture for each of these moods: ${names.join(', ')}. End every reply with one mood tag on its own, exactly like [mood: ${names[0]}], ` +
    'choosing the mood that best fits the reply. The tag is removed before the user sees the reply; never mention it.'
  );
}

/** Removes mood tags from a reply; returns the clean text and the last tagged mood (if any). */
export function splitMood(text: string): { text: string; mood: string | null } {
  let mood: string | null = null;
  const clean = text
    .replace(/\[\s*mood\s*:\s*([^\]\n]{1,30})\]/gi, (_m, name: string) => {
      mood = cleanMood(name) || mood;
      return '';
    })
    .replace(/[ \t]+\n/g, '\n')
    .trimEnd();
  return { text: clean, mood };
}
