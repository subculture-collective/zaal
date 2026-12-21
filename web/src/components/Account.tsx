// Sign up, sign in with a password or a passkey, reset a password, manage passkeys, and for
// streamers make a stream key and manage their channel. Signed in, a sidebar lists the sections
// (sections.ts), each named by the address fragment. It calls the control plane's /api on the
// same origin; see control/README.md.

import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  ApiError,
  api,
  emailLink,
  messageOf,
  needsSecondFactor,
  type SignInReply,
  type User,
} from "../account-api.ts";
import "../styles/account.css";
import { channelOf } from "../emotes.ts";
import { followStore } from "../follow-store.ts";
import { accountSections, ownsChannel } from "../sections.ts";
import { readViewer, sessionChanged } from "../viewer.ts";
import { ResetForm, SecondFactorForm, SignedOutForms } from "./AccountForms.tsx";
import { BirthDatePrompt } from "./BirthDatePrompt.tsx";
import { ChannelInfoSection } from "./ChannelInfo.tsx";
import { ChannelModerators } from "./ChannelModerators.tsx";
import { ChatCommands } from "./ChatCommands.tsx";
import { ConfirmEmailPrompt } from "./ConfirmEmailPrompt.tsx";
import { DeckSettings } from "./DeckSettings.tsx";
import { EmotesSection } from "./Emotes.tsx";
import { IPBans } from "./IPBans.tsx";
import { Passkeys } from "./Passkeys.tsx";
import { PointSettings } from "./PointSettings.tsx";
import { Preferences } from "./Preferences.tsx";
import { Profile, SignInDetails } from "./Profile.tsx";
import { QuickAddSettings } from "./QuickAdd.tsx";
import { SafetyGroups } from "./SafetyGroups.tsx";
import { SectionLayout } from "./SectionLayout.tsx";
import { Sessions } from "./Sessions.tsx";
import { StreamKeySection } from "./StreamKey.tsx";
import { TwoFactor } from "./TwoFactor.tsx";

type Session =
  | { kind: "loading" }
  | { kind: "signedOut" }
  | { kind: "reset" }
  // A password or link was accepted; the account's two-factor code is still needed.
  | { kind: "twoFactor"; challenge: string }
  // The page could not reach the server, so it cannot tell.
  | { kind: "failed" }
  | { kind: "signedIn"; user: User };

type Start = Exclude<Session, { kind: "loading" }> & { status: string };

/** After a sign-in, goes back to the page where the viewer pressed Follow, if they did. */
function backToFollow(): void {
  const back = followStore().pendingPath();
  if (back) location.assign(back);
}

/** What the page shows first: an emailed link is followed, otherwise the session decides. */
async function start(): Promise<Start> {
  const link = emailLink(location.hash);
  if (link.kind === "verify") {
    // The token leaves the address bar once used.
    history.replaceState(history.state, "", location.pathname);
    try {
      const reply = await api<SignInReply>("POST", "/api/auth/verify-email", {
        token: link.token,
      });
      if (needsSecondFactor(reply)) {
        return { kind: "twoFactor", challenge: reply.challenge, status: twoFactorStatus };
      }
      backToFollow();
      return { kind: "signedIn", user: reply, status: signedInAs(reply) };
    } catch (error) {
      return { kind: "signedOut", status: messageOf(error) };
    }
  }
  if (link.kind === "email") {
    try {
      const user = await api<User>("POST", "/api/me/email/confirm", { token: link.token });
      history.replaceState(history.state, "", location.pathname);
      return { kind: "signedIn", user, status: `email address changed to ${user.email}` };
    } catch (error) {
      // Signed out, the link is kept: it works once the owner signs in and opens it again.
      if (error instanceof ApiError && error.status === 401) {
        return { kind: "signedOut", status: "sign in, then open the link in your email again" };
      }
      history.replaceState(history.state, "", location.pathname);
      const reason = messageOf(error);
      try {
        const user = await readViewer();
        return { kind: "signedIn", user, status: reason };
      } catch {
        return { kind: "signedOut", status: reason };
      }
    }
  }
  if (link.kind === "reset") return { kind: "reset", status: "choose a new password" };
  try {
    const user = await readViewer();
    return { kind: "signedIn", user, status: signedInAs(user) };
  } catch (error) {
    if (error instanceof ApiError) return { kind: "signedOut", status: "signed out" };
    return { kind: "failed", status: messageOf(error) };
  }
}

const signedInAs = (user: User) => `signed in as ${user.name} (${user.role})`;
const twoFactorStatus = "enter your two-factor code";

export function Account() {
  // Share single-use token checks across StrictMode effects but never across visits.
  const started = useRef<Promise<Start> | undefined>(undefined);
  const [session, setSession] = useState<Session>({ kind: "loading" });
  const [status, setStatus] = useState("loading");

  useEffect(() => {
    let current = true;
    started.current ??= start();
    void started.current.then(({ status, ...first }) => {
      if (!current) return;
      setSession(first);
      setStatus(status);
    });
    return () => {
      current = false;
    };
  }, []);

  const signedIn = (user: User) => {
    setSession({ kind: "signedIn", user });
    setStatus(signedInAs(user));
    window.dispatchEvent(new Event(sessionChanged));
    backToFollow();
  };
  const challenged = (challenge: string) => {
    setSession({ kind: "twoFactor", challenge });
    setStatus(twoFactorStatus);
  };

  const statusLine = (
    <p role="status" className="status">
      {status}
    </p>
  );
  return (
    <div className="account">
      {session.kind !== "signedIn" && (
        <>
          <h1>Account</h1>
          {statusLine}
        </>
      )}
      {(session.kind === "signedOut" ||
        session.kind === "reset" ||
        session.kind === "twoFactor" ||
        session.kind === "failed") && <Preferences />}
      {session.kind === "signedOut" && (
        <SignedOutForms onSignedIn={signedIn} onChallenge={challenged} onStatus={setStatus} />
      )}
      {session.kind === "reset" && <ResetForm onSignedIn={signedIn} onChallenge={challenged} />}
      {session.kind === "twoFactor" && (
        <SecondFactorForm
          challenge={session.challenge}
          onSignedIn={signedIn}
          onCancel={() => {
            setSession({ kind: "signedOut" });
            setStatus("signed out");
          }}
        />
      )}
      {session.kind === "signedIn" && (
        <SignedIn
          status={statusLine}
          user={session.user}
          onUser={(user) => setSession({ kind: "signedIn", user })}
          onProfile={(user) => {
            setSession({ kind: "signedIn", user });
            setStatus(signedInAs(user));
            window.dispatchEvent(new Event(sessionChanged));
          }}
          onStatus={setStatus}
          onSignedOut={() => {
            setSession({ kind: "signedOut" });
            setStatus("signed out");
            window.dispatchEvent(new Event(sessionChanged));
          }}
        />
      )}
    </div>
  );
}

interface SignedInProps {
  status: ReactNode;
  user: User;
  onUser: (user: User) => void;
  onProfile: (user: User) => void;
  onStatus: (status: string) => void;
  onSignedOut: () => void;
}

/** The signed-in page: the sections, under the date-of-birth prompt if one is needed. */
function SignedIn({ status, user, onUser, onProfile, onStatus, onSignedOut }: SignedInProps) {
  const channel = channelOf(user.name);
  return (
    <SectionLayout
      title="Account"
      label="Account sections"
      status={status}
      notice={
        <>
          {user.needs_birth_date && <BirthDatePrompt onUser={onUser} />}
          {user.email_verified === false && <ConfirmEmailPrompt email={user.email} />}
        </>
      }
      sections={accountSections(user.role)}
      links={ownsChannel(user.role) ? ownerLinks : []}
      panels={{
        profile: <Profile user={user} onUser={onProfile} />,
        security: (
          <>
            <SignInDetails user={user} onStatus={onStatus} />
            <TwoFactor onStatus={onStatus} />
            <Sessions />
            <Passkeys onSignedOut={onSignedOut} />
            {user.role === "admin" && <IPBans />}
          </>
        ),
        preferences: <Preferences />,
        channel: (
          <>
            <StreamKeySection onUser={onUser} />
            <ChannelInfoSection channel={channel} />
          </>
        ),
        chat: (
          <>
            <ChannelModerators channel={channel} />
            <ChatCommands channel={channel} />
            <EmotesSection channel={channel} />
            <SafetyGroups key={`groups-${channel}`} />
          </>
        ),
        points: <PointSettings key={channel} />,
        deck: (
          <>
            <DeckSettings key={channel} />
            <QuickAddSettings key={`quick-${channel}`} />
          </>
        ),
      }}
    />
  );
}

const ownerLinks = [
  { label: "Producer desk", href: "/desk" },
  { label: "Moderation", href: "/moderate" },
];
