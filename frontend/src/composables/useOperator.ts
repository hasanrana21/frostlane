import { ref } from "vue";
import { tr } from "./useLang";

// There is no login. Each time the page opens it gets one of these nicknames, so a
// first-time user can approve at once and History shows different people. It can be edited.
const NAMES: Array<[en: string, bn: string]> = [
  ["Yeti", "ইয়েতি"],
  ["Frosty", "ফ্রস্টি"],
  ["Penguin", "পেঙ্গুইন"],
  ["Igloo", "ইগলু"],
  ["Icicle", "আইসিকল"],
  ["Kulfi", "কুলফি"],
  ["Snowball", "স্নোবল"],
  ["Polar", "পোলার"],
  ["Blizzard", "ব্লিজার্ড"],
  ["Popsicle", "পপসিকল"],
];
const STORAGE_KEY = "frostlane.lastName"; // index of the last name, so it never comes twice in a row

function pickName(): string {
  let last = -1;
  // localStorage can throw (private mode, disabled storage): never let that break the app.
  try {
    last = Number(localStorage.getItem(STORAGE_KEY) ?? -1);
  } catch {
    // ignore: a name may then repeat
  }
  const others = NAMES.map((_, i) => i).filter((i) => i !== last);
  const i = others[Math.floor(Math.random() * others.length)]!;
  try {
    localStorage.setItem(STORAGE_KEY, String(i));
  } catch {
    // ignore
  }
  return tr(...NAMES[i]!);
}

// Module-level ref: every component shares the same operator name.
const operator = ref(pickName());

export function useOperator() {
  return { operator };
}
