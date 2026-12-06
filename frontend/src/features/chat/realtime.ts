import { normalizeMessage } from '../../lib/api';
import { mockBus } from '../../lib/mockFallback';
import { supabase } from '../../lib/supabase';
import type { BriefVersion, Message, Milestone } from '../../types';

export interface ChannelSubscriptionHandlers {
  onInsert: (msg: Message) => void;
  onUpdate: (msg: Message) => void;
}

export interface ServerRealtimeHandlers {
  onMilestoneChange?: (milestone: Milestone) => void;
  onBriefVersionInsert?: (version: BriefVersion) => void;
}

export function subscribeChannel(channelId: string, handlers: ChannelSubscriptionHandlers): () => void {
  if (!supabase) {
    return mockBus.subscribe(channelId, handlers);
  }

  const ch = supabase
    .channel(`messages:${channelId}`)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'messages', filter: `channel_id=eq.${channelId}` },
      (payload) => handlers.onInsert(normalizeMessage(payload.new as Record<string, unknown>)),
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'messages', filter: `channel_id=eq.${channelId}` },
      (payload) => handlers.onUpdate(normalizeMessage(payload.new as Record<string, unknown>)),
    )
    .subscribe();

  return () => {
    void supabase?.removeChannel(ch);
  };
}

export const subscribeToMessages = subscribeChannel;

export function subscribeServerUpdates(serverId: string, handlers: ServerRealtimeHandlers): () => void {
  if (!supabase) {
    return mockBus.subscribeServer(serverId, handlers);
  }

  const ch = supabase
    .channel(`server:${serverId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'milestones', filter: `server_id=eq.${serverId}` },
      (payload) => {
        if (payload.new && handlers.onMilestoneChange) {
          handlers.onMilestoneChange(payload.new as Milestone);
        }
      },
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'brief_versions', filter: `server_id=eq.${serverId}` },
      (payload) => {
        if (payload.new && handlers.onBriefVersionInsert) {
          handlers.onBriefVersionInsert(payload.new as BriefVersion);
        }
      },
    )
    .subscribe();

  return () => {
    void supabase?.removeChannel(ch);
  };
}
