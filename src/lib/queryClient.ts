import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: 1,
    },
  },
});

export const studentQueryKeys = {
  all: ['student'] as const,
  home: (uid: string) => ['student', 'home', uid] as const,
  classroom: (uid: string) => ['student', 'classroom', uid] as const,
  labFile: (uid: string, courseId: string) => ['student', 'lab-file', uid, courseId] as const,
};
