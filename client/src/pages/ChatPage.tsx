import { useEffect, useState } from 'react';
import { ChatThread } from '../components/ChatThread';
import { ConversationInfoPanel } from '../components/ConversationInfoPanel';
import { ConversationSidebar } from '../components/ConversationSidebar';
import { CloseIcon } from '../components/Icons';
import { useChatStore } from '../stores/chatStore';

export function ChatPage() {
  const conversations = useChatStore((s) => s.conversations);
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const errorBanner = useChatStore((s) => s.errorBanner);
  const clearError = useChatStore((s) => s.clearError);
  const initRealtime = useChatStore((s) => s.initRealtime);
  const teardownRealtime = useChatStore((s) => s.teardownRealtime);
  const fetchConversations = useChatStore((s) => s.fetchConversations);
  const selectConversation = useChatStore((s) => s.selectConversation);

  const [showInfoPanel, setShowInfoPanel] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1120 : true
  );

  useEffect(() => {
    void fetchConversations();
    initRealtime();
    return () => {
      teardownRealtime();
    };
  }, [fetchConversations, initRealtime, teardownRealtime]);

  const activeConversation =
    conversations.find((c) => c.id === activeConversationId) ?? null;

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {errorBanner && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-red-200 bg-red-50 px-4 py-2 text-xs font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/70 dark:text-red-300"
        >
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={clearError}
            aria-label="Đóng thông báo lỗi"
            className="rounded p-0.5 hover:bg-red-100 dark:hover:bg-red-900/50"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Column 1: Conversation Sidebar */}
        <div
          className={`h-full w-full shrink-0 md:w-80 ${
            activeConversationId ? 'hidden md:block' : 'block'
          }`}
        >
          <ConversationSidebar
            onSelectConversation={(id) => {
              void selectConversation(id);
            }}
          />
        </div>

        {/* Column 2: Main Chat Thread */}
        <div
          className={`min-w-0 flex-1 ${
            activeConversationId ? 'flex' : 'hidden md:flex'
          }`}
        >
          <ChatThread
            conversation={activeConversation}
            showInfoPanel={showInfoPanel}
            onToggleInfoPanel={() => setShowInfoPanel((prev) => !prev)}
            onBackMobile={() => {
              void selectConversation(null);
            }}
          />
        </div>

        {/* Column 3: Conversation Info Panel (Desktop inline, Tablet/Mobile overlay drawer) */}
        {showInfoPanel && (
          <>
            <div
              className="fixed inset-0 z-20 bg-slate-950/35 lg:hidden"
              onClick={() => setShowInfoPanel(false)}
              aria-hidden="true"
            />
            <div className="fixed inset-y-0 right-0 z-30 h-full w-80 max-w-[85vw] shrink-0 shadow-lg lg:static lg:z-auto lg:w-76 lg:shadow-none">
              <ConversationInfoPanel
                conversation={activeConversation}
                onClose={() => setShowInfoPanel(false)}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
