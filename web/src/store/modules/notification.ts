import { defineStore } from 'pinia';
import { store } from '@/store';
import { MessageRow, MessageTab, parseMessage } from '@/enums/systemMessageEnum';

export interface INotificationStore {
  messages: MessageTab[];
  notifyUnread: number;
  noticeUnread: number;
  letterUnread: number;
  newMessage: MessageRow | null;
}

export const notificationStore = defineStore('notificationStore', {
  state: (): INotificationStore => ({
    messages: [
      {
        key: 1,
        name: '通知',
        badgeProps: { type: 'warning' },
        list: [],
      },
      {
        key: 2,
        name: '公告',
        badgeProps: { type: 'error' },
        list: [],
      },
      {
        key: 3,
        name: '私信',
        badgeProps: { type: 'info' },
        list: [],
      },
    ],
    notifyUnread: 0,
    noticeUnread: 0,
    letterUnread: 0,
    newMessage: null,
  }),
  getters: {
    getMessages(): MessageTab[] {
      return this.messages;
    },
  },
  actions: {
    setMessages(messages) {
      this.messages = messages;
    },
    triggerNewMessages(message) {
      message = parseMessage(message);
      this.addMessages(message);
      this.newMessage = message;
    },
    addMessages(message: MessageRow) {
      switch (message.type) {
        case 1:
          this.messages[0].list.push(message);
          this.notifyUnread++;
          break;
        case 2:
          this.messages[1].list.push(message);
          this.noticeUnread++;
          break;
        case 3:
          this.messages[2].list.push(message);
          this.letterUnread++;
          break;
      }
    },
    // Legacy inbox routes are disabled in AuroraOps; do not fetch a nonexistent feed.
    pullMessages() {},
    getUnreadCount() {
      const count = this.notifyUnread + this.noticeUnread + this.letterUnread;
      if (count > 0) {
        return count;
      }
      return 0;
    },
  },
});

// Need to be used outside the setup
export function notificationStoreWidthOut() {
  return notificationStore(store);
}
