// chat.html: the chat panel on its own, as a pop-out. With no video, messages show as they arrive.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ChatRoom } from "../chat/room.ts";
import { ChatPanel } from "./components/ChatPanel.tsx";
import { ChatSettings } from "./components/ChatSettings.tsx";
import { chatConfig } from "./config.ts";

const root = document.getElementById("root");
if (!root) throw new Error("page has no #root element");

import "./styles/zaal.css";

const config = chatConfig(import.meta.env, location.search);

function ChatPage() {
  const [room, setRoom] = useState<ChatRoom | null>(null);
  return (
    <main className="chat-page">
      <header className="chat-page-head">
        <h1>Zaal chat</h1>
        <ChatSettings room={room} />
      </header>
      <ChatPanel config={config} onRoom={setRoom} />
    </main>
  );
}

createRoot(root).render(
  <StrictMode>
    <ChatPage />
  </StrictMode>,
);
