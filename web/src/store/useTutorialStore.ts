import { create } from '@/lib/store';

export interface TutorialStep {
    targetSelector: string;
    message: string;
    state: 'waving' | 'typing' | 'locking' | 'friends' | 'happy' | 'support';
    title: string;
}

interface TutorialState {
    isActive: boolean;
    currentStep: number;
    steps: TutorialStep[];
    startTutorial: () => void;
    nextStep: () => void;
    prevStep: () => void;
    endTutorial: () => void;
}

const DASHBOARD_STEPS: TutorialStep[] = [
    {
        targetSelector: '[data-tutorial="mascot-welcome"]',
        title: "Welcome!",
        message: "Hi! I'm Voxy. Let me show you around!",
        state: 'waving'
    },
    {
        targetSelector: '[data-tutorial="friends-sidebar"]',
        title: "Friends",
        message: "See your friends and their status. Click one to chat, call or invite them.",
        state: 'happy'
    },
    {
        targetSelector: '[data-tutorial="groups-section"]',
        title: "Groups",
        message: "A fixed call and chat for the same people. Only members get in, and you see who's inside.",
        state: 'friends'
    },
    {
        targetSelector: '[data-tutorial="create-room"]',
        title: "Start a Call",
        message: "Start your own private, encrypted conversation here.",
        state: 'typing'
    },
    {
        targetSelector: '[data-tutorial="add-friends"]',
        title: "Add Friends",
        message: "Add people by their username. Then you can call them, invite them to calls and start groups.",
        state: 'friends'
    },
    {
        targetSelector: '[data-tutorial="open-rooms-section"]',
        title: "Active Calls",
        message: "Join calls your friends have already opened.",
        state: 'friends'
    },
    {
        targetSelector: '[data-tutorial="user-dropdown"]',
        title: "Your Account",
        message: "Manage your profile, avatar, and app settings.",
        state: 'waving'
    },
    {
        targetSelector: '[data-tutorial="mascot-welcome"]',
        title: "All set!",
        message: "You're ready to explore. Have fun chatting!",
        state: 'support'
    }
];

export const useTutorialStore = create<TutorialState>((set) => ({
    isActive: false,
    currentStep: 0,
    steps: DASHBOARD_STEPS,
    startTutorial: () => set({ isActive: true, currentStep: 0 }),
    nextStep: () => set((state) => ({
        currentStep: Math.min(state.currentStep + 1, state.steps.length - 1)
    })),
    prevStep: () => set((state) => ({
        currentStep: Math.max(state.currentStep - 1, 0)
    })),
    endTutorial: () => set({ isActive: false, currentStep: 0 }),
}));
