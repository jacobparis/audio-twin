import type { Metadata } from "next";
import Link from "next/link";
import { CONTACT, CONTACT_URL, LegalPage, Section } from "@/components/Legal";

export const metadata: Metadata = {
  title: "Terms",
  description: "The rules for using Audio Twin.",
  alternates: { canonical: "/terms" },
};

export default function Terms() {
  return (
    <LegalPage title="Terms">
      <Section title="The basics">
        <p>
          Audio Twin is a free beta hobby project. It is not affiliated with, endorsed by, or connected to Spotify.
          &quot;Spotify&quot; and &quot;Spotify Wrapped&quot; are trademarks of Spotify AB and are used here only to
          describe what the site does.
        </p>
        <p>By submitting a card you confirm you&apos;re 16 or older and agree to these terms and the <Link href="/privacy" prefetch={false}>Privacy Policy</Link>.</p>
      </Section>

      <Section title="No guarantees">
        <p>
          Matching is a best guess based on what people type. We can&apos;t promise you&apos;ll find your twin, that a
          match is really your twin, or that the site will always be available. The service is provided &quot;as
          is&quot;.
        </p>
      </Section>

      <Section title="Play fair">
        <ul>
          <li>Only enter your own card and your own details.</li>
          <li>No fake cards, spam, impersonation, or scraping.</li>
          <li>Don&apos;t harass, threaten or misuse anyone&apos;s contact details.</li>
        </ul>
        <p>We may remove entries that break these rules.</p>
      </Section>

      <Section title="Meeting people">
        <p>
          You decide whether to share contact details, and with whom. Be careful when contacting strangers online.
          We&apos;re not responsible for what happens between users once contact details are exchanged.
        </p>
      </Section>

      <Section title="Liability">
        <p>
          To the extent the law allows, we&apos;re not liable for indirect damages or for losses caused by other users.
          Nothing in these terms limits rights you have under mandatory consumer law.
        </p>
      </Section>

      <Section title="Changes and contact">
        <p>
          We may update these terms. The date at the top shows the latest version. Questions:{" "}
          <a href={CONTACT_URL}>{CONTACT}</a>.
        </p>
      </Section>
    </LegalPage>
  );
}
