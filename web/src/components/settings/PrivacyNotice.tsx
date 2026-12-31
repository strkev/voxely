import { Modal, ModalBody } from '@/components/ui/Modal';

const SECTIONS: { title: string; text: string[] }[] = [
    {
        title: 'Your account',
        text: [
            'Your name, colour, friends, groups and signed-in devices are stored on the server.',
            'Your password never leaves your browser. The server keeps a value derived from it to check your sign-in, and your encryption keys locked with your password. It can open neither.',
        ],
    },
    {
        title: 'Chats with friends and in groups',
        text: [
            'Messages, polls and cards are encrypted in your browser and stored on the server in that form. Only the people in the chat can read them.',
            'The server does see who writes to whom and when, how long a message is, who is mentioned, who voted or reacted (not with which emoji) and what is pinned. It also knows how far you have read and passes on that you are typing.',
            'Messages stay until you delete them, or until their time is up if the chat has disappearing messages. A chat can hold 100 MB on the server.',
            'When you unfriend someone, your chat is deleted after 30 days; a group chat goes with its group.',
            'You can turn off read receipts. Others then do not see what you have read, and you do not see what they have.',
            'If you delete your account, your chats with friends are deleted. What you wrote in groups stays there for the others.',
        ],
    },
    {
        title: 'Chats with zero knowledge',
        text: [
            'Messages are kept only on the devices of the people in the chat, encrypted there too.',
            'If someone is offline, a message for them waits on the server, end-to-end encrypted, until everyone has received it, for 30 days at most. Then it is deleted there.',
            'You can switch it in the settings of each chat. Clearing your browser data deletes your copy, so export a backup if you need one.',
        ],
    },
    {
        title: 'Calls, their chats and files',
        text: [
            'Audio, video, screen shares, the chat of a call and files are end-to-end encrypted and never stored. They are gone when the call ends.',
            'Who called whom and when is kept for 30 days for your call list.',
        ],
    },
    {
        title: 'Reminders and notifications',
        text: [
            'If you set a reminder, the server knows its time, but not what it is about.',
            'Notifications say who wrote, never what.',
            'The server remembers that you set "Do not disturb", so nothing rings while the app is closed.',
        ],
    },
];

/** Settings → Profile & Account: what is stored, how and when. Keep it true (ARCHITECTURE.md). */
export function PrivacyNotice({ onClose }: { onClose: () => void }) {
    return (
        <Modal title="Privacy notice" onClose={onClose} layer="nested" className="max-w-lg">
            <ModalBody className="flex flex-col gap-5">
                {SECTIONS.map(s => (
                    <section key={s.title}>
                        <h3 className="text-sm font-semibold text-text-main mb-1.5">{s.title}</h3>
                        <ul className="list-disc pl-5 flex flex-col gap-1.5 text-sm leading-relaxed text-text-muted">
                            {s.text.map(t => <li key={t} className="pl-1">{t}</li>)}
                        </ul>
                    </section>
                ))}
            </ModalBody>
        </Modal>
    );
}
