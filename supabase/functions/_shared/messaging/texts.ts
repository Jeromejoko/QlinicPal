// Backlog task 18: the texts of automatic reminders, the same words as the ones sent by hand (src/lib/i18n/messages.*.ts,
// "msgText.*"; tests/unit/automatic-reminders.test.ts checks they stay the same). Clinic name, first name, date and
// time at the site, the site's phone: never a doctor, department, reason or anything medical (11.03 D6).

export type ReminderType = "appointment_confirmation" | "appointment_day_before" | "appointment_hour_before" | "follow_up_recall";
export type Lang = "fr" | "en";

const TEXTS: Record<Lang, Record<ReminderType | "callPhone" | "callClinic", string>> = {
  fr: {
    appointment_confirmation: "Bonjour, ici {clinic}. Le rendez-vous de {name} est fixé au {date} à {time}. Pour le modifier, {call}.",
    appointment_day_before: "Bonjour, ici {clinic}. Rappel : {name} a rendez-vous le {date} à {time}. Questions : {call}.",
    appointment_hour_before: "Bonjour, ici {clinic}. Le rendez-vous de {name} est aujourd'hui à {time}. En cas d'empêchement, {call}.",
    follow_up_recall: "Bonjour, ici {clinic}. Le médecin souhaite revoir {name} vers le {date}. Pour fixer l'heure, {call}.",
    callPhone: "appelez le {phone}",
    callClinic: "appelez la clinique",
  },
  en: {
    appointment_confirmation: "Hello, this is {clinic}. The appointment for {name} is booked for {date} at {time}. To change it, {call}.",
    appointment_day_before: "Hello, this is {clinic}. Reminder: {name} has an appointment on {date} at {time}. Questions: {call}.",
    appointment_hour_before: "Hello, this is {clinic}. The appointment for {name} is today at {time}. If you cannot come, please {call}.",
    follow_up_recall: "Hello, this is {clinic}. The doctor would like to see {name} again around {date}. To book a time, {call}.",
    callPhone: "call {phone}",
    callClinic: "call the clinic",
  },
};

const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? "");

/** "+237699000001" -> "+237 699 00 00 01", as src/lib/phone.ts formatPhone. */
export function formatPhone(phone: string): string {
  const cm = /^\+237(\d)(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(phone);
  if (cm) return `+237 ${cm[1]}${cm[2]} ${cm[3]} ${cm[4]} ${cm[5]}`;
  return phone.replace(/^(\+\d{3})(\d+)$/, "$1 $2");
}

export interface ReminderFacts {
  type: ReminderType; language: string; clinicName: string; firstName: string; targetAt: string; timezone: string;
  sitePhone: string | null;
}

/** The values a reminder needs, also used as the numbered values of an approved WhatsApp template (1 to 5). */
export function reminderValues(f: ReminderFacts): { clinic: string; name: string; date: string; time: string; call: string } {
  const lang: Lang = f.language === "en" ? "en" : "fr";
  const intl = lang === "fr" ? "fr-FR" : "en-GB";
  const when = new Date(f.targetAt);
  return {
    clinic: f.clinicName,
    name: f.firstName,
    date: new Intl.DateTimeFormat(intl, { weekday: "long", day: "numeric", month: "long", timeZone: f.timezone }).format(when),
    time: new Intl.DateTimeFormat(intl, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: f.timezone }).format(when),
    call: f.sitePhone ? fill(TEXTS[lang].callPhone, { phone: formatPhone(f.sitePhone) }) : TEXTS[lang].callClinic,
  };
}

export function reminderText(f: ReminderFacts): string {
  const lang: Lang = f.language === "en" ? "en" : "fr";
  return fill(TEXTS[lang][f.type], reminderValues(f));
}

// Backlog task 19: the doctor's morning summary. Counts and times only: never a patient name or anything medical.
const DAY: Record<Lang, { one: string; many: string; hello: string; helloName: string }> = {
  fr: {
    hello: "Bonjour",
    helloName: "Bonjour {name}",
    one: "{hello}, votre journée à {clinic} : 1 rendez-vous, à {first}. Détails dans QlinicPal.",
    many: "{hello}, votre journée à {clinic} : {count} rendez-vous, de {first} à {last}. Détails dans QlinicPal.",
  },
  en: {
    hello: "Good morning",
    helloName: "Good morning {name}",
    one: "{hello}, your day at {clinic}: 1 appointment, at {first}. Details in QlinicPal.",
    many: "{hello}, your day at {clinic}: {count} appointments, from {first} to {last}. Details in QlinicPal.",
  },
};

export interface DayFacts {
  language: string; name: string | null; clinicName: string; count: number; firstAt: string; lastAt: string; timezone: string;
}

/** The numbered values of the approved WhatsApp template (1 name, 2 clinic, 3 count, 4 first, 5 last). */
export function dayValues(f: DayFacts): { name: string; clinic: string; count: string; first: string; last: string } {
  const lang: Lang = f.language === "en" ? "en" : "fr";
  const time = (iso: string) => new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB",
    { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: f.timezone }).format(new Date(iso));
  return { name: f.name ?? "", clinic: f.clinicName, count: String(f.count), first: time(f.firstAt), last: time(f.lastAt) };
}

export function dayText(f: DayFacts): string {
  const lang: Lang = f.language === "en" ? "en" : "fr";
  const v = dayValues(f);
  const hello = f.name ? fill(DAY[lang].helloName, { name: f.name }) : DAY[lang].hello;
  return fill(f.count === 1 ? DAY[lang].one : DAY[lang].many, { ...v, hello });
}

// Backlog task 20: every news or campaign message ends with how to unsubscribe (task 22 sends them).
const UNSUBSCRIBE: Record<Lang, string> = { fr: "Répondez STOP pour vous désabonner.", en: "Reply STOP to unsubscribe." };

/** The clinic's text, then the clinic's name and the unsubscribe line. Added once, even if the text already ends so. */
export function newsText(text: string, clinicName: string, language: string): string {
  const lang: Lang = language === "en" ? "en" : "fr";
  const body = text.trim();
  const footer = UNSUBSCRIBE[lang];
  if (body.endsWith(footer)) return body;
  return `${body}\n\n${clinicName} · ${footer}`;
}
