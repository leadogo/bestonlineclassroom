import { toHtml } from "./reminders.ts";

// MAR-74 email 1 and Zain's shared footer. The seat date can move off Tuesday.
export function liveConfirmation(name: string, email: string, start: Date, end: Date, join: string, calendar: string, unsubscribe: string) {
  const day = start.toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric" });
  const time = (timeZone: string) => start.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  const east = time("America/New_York");
  const west = time("America/Los_Angeles").replace(":00", "");
  const minutes = Math.round((end.getTime() - start.getTime()) / 60_000);
  const body = `Hey ${name},

You're in.

Please reply YES to confirm your seat.

**Your seat is saved for ${day} at ${east} ET (${west} Pacific).**

It's a live workshop on Zoom, with me. Not a recording.

The topic:

**How to get AI to book buyer and seller appointments for you.**

Here's your personal link. Don't share it, it's tied to your seat:

${join}

Add it to your calendar right now so you don't forget:

${calendar}

Block off ${minutes === 120 ? "2 hours" : `${minutes} minutes`} and bring your questions.

I'll send you a reminder before we start.

-Will

Thank you for taking the time to read this email. This message is part of an ongoing conversation between us, and I want to take a moment to ensure you have full transparency about why you received this message, how your information is handled, and what to expect from future emails.

**Why You’re Receiving This Email:**

You’re receiving this email because, at some point, you opted in to receive updates, news, or information on a specific topic we’ve previously discussed or shared. Whether it was through a subscription, a form submission, or another form of communication, your information was shared willingly, and we respect your decision to connect with us. If you’re wondering about the nature of our correspondence, rest assured that we aim to keep all emails relevant, timely, and free from unnecessary clutter. This includes respecting your inbox and refraining from sending irrelevant messages.

**Your Privacy is Important:**

We value your trust and take your privacy very seriously. The information you provide is securely stored and never shared, sold, or used outside the purpose for which you provided it. If you ever want to review how we handle your data, feel free to contact us directly. Transparency is our priority, and we’re happy to address any questions you might have. You are always in control of the information you share. If you feel that any part of your subscription or interaction needs clarification, let us know. We’re here to provide accurate answers and ensure your satisfaction.

**How to Unsubscribe or Manage Your Preferences:**

We understand that everyone’s inbox is different. If you ever find our emails no longer relevant, there’s no hard feelings. You can easily manage your email preferences or unsubscribe using the link provided below. By clicking the unsubscribe link, you’ll be taken to a page where you can either adjust your communication preferences (such as receiving fewer emails or only on specific topics) or completely remove yourself from our list. The process is straightforward, and any changes will take effect promptly. We don’t use tricks or gimmicks to keep you subscribed. Our priority is to ensure that our emails add value to your day, and if they don’t, we respect your decision to part ways.

**Accessibility and Communication:**

If you have any trouble accessing the unsubscribe page, managing preferences, or understanding why you’re receiving this email, you can reach out directly to our support team. We aim to provide a response within a reasonable time frame and address your concerns effectively. Our communication is designed to be as inclusive as possible, but we know there’s always room for improvement. If you have any feedback on how we can make our emails more accessible or relevant, please don’t hesitate to share.

**A Commitment to Non-Intrusive Emails:**

We aim to create a non-intrusive communication experience. This means we won’t overwhelm your inbox with excessive messages, and we work hard to ensure our content remains clear and concise. The purpose of this email is to stay connected with you and provide updates or information that we believe is meaningful. If we ever fail to meet these standards, we encourage you to let us know. Feedback, whether positive or constructive, is always appreciated. Your thoughts help us understand how we can do better and improve our communication approach. While we cannot guarantee every suggestion will be implemented, we will take the time to carefully review and consider your input. We strive to ensure all communication channels are open and readily available to you. Whether it’s a question, comment, or concern, our team is ready to assist.

Sent to: ${email}

Unsubscribe ${unsubscribe}

William Kabrall, 1100 8 Ave SW Ste 222, Calgary, AB T2P 3T8`;
  const preview = day.split(",")[0] + " at " + east.replace(":00", "") + " ET, save this one";
  return {
    subject: "You're in. Here's your link",
    text: body.replaceAll("**", ""),
    html: `<span style="display:none">${preview}</span>` + toHtml(body).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>"),
  };
}
