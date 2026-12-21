import type { CommandContext } from "./jukebox-service.js";

export type ChatPlatform = "dingtalk" | "feishu" | "wecom";

export type ChatConnectionStatus =
  | "stopped"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

export interface ChatConnectionState {
  connected: boolean;
  reconnecting: boolean;
  queuedMessages: number;
  droppedMessages: number;
  status: ChatConnectionStatus;
}

export type ChatCommandContext = Omit<CommandContext, "conversationId"> & {
  platform: ChatPlatform;
  /** Platform-qualified conversation key used to isolate per-chat state. */
  conversationId: string;
};

export type ChatMessageHandler = (
  rawText: string,
  context: ChatCommandContext,
) => string | Promise<string>;

export interface ChatPlatformBot {
  readonly platform: ChatPlatform;
  readonly isRunning: boolean;
  readonly connectionState: ChatConnectionState;
  start(): Promise<void>;
  stop(): Promise<void>;
}
