import React, { useState, useEffect } from 'react';
import {
  Member,
  CurrentRound,
  ArchivedRound,
  BookCandidate,
  MemberReadingProgress,
  BookReview,
  MeetingComment,
} from './types';
import {
  getStoredMembers,
  saveMembers,
  getStoredCurrentRound,
  saveCurrentRound,
  getStoredArchive,
  saveArchive,
  getCurrentUserId,
  setCurrentUserId,
  calculateReadingDates,
} from './utils/storage';
import {
  testFirestoreConnection,
  subscribeToMembers,
  subscribeToCurrentRound,
  subscribeToArchive,
  saveCurrentRoundToFirestore,
  updateCurrentRoundFieldsInFirestore,
  updateMemberProgressInFirestore,
  upsertCandidateInFirestore,
  upsertReviewInFirestore,
  addCommentInFirestore,
  updateCommentInFirestore,
  likeCommentInFirestore,
  removeMemberFromCurrentRoundInFirestore,
  saveMemberToFirestore,
  deleteMemberFromFirestore,
  saveArchiveToFirestore,
  deleteArchiveFromFirestore,
  initializeFirestoreIfEmpty,
} from './lib/firebase';
import { Header, TabType } from './components/Header';
import { HeroBanner } from './components/HeroBanner';
import { Part1BookSelection } from './components/Part1BookSelection';
import { Part1ReadingPeriod } from './components/Part1ReadingPeriod';
import { Part2Reviews } from './components/Part2Reviews';
import { Part2MeetingWrapup } from './components/Part2MeetingWrapup';
import { PastRoundsArchive } from './components/PastRoundsArchive';
import { RouletteModal } from './components/RouletteModal';
import { NewRoundModal } from './components/NewRoundModal';
import { MemberManagementModal } from './components/MemberManagementModal';

export default function App() {
  const [members, setMembers] = useState<Member[]>(getStoredMembers);
  const [currentMemberId, setCurrentMemberIdState] = useState<string>(getCurrentUserId);
  const [currentRound, setCurrentRound] = useState<CurrentRound>(getStoredCurrentRound);
  const [archive, setArchive] = useState<ArchivedRound[]>(getStoredArchive);

  // Remote Firestore Load Readiness Flags (prevents local initial state from overwriting cloud data)
  const [isMembersLoaded, setIsMembersLoaded] = useState<boolean>(false);
  const [isRoundLoaded, setIsRoundLoaded] = useState<boolean>(false);
  const [isArchiveLoaded, setIsArchiveLoaded] = useState<boolean>(false);
  const isFirestoreReady = isMembersLoaded && isRoundLoaded && isArchiveLoaded;

  // Real-Time Sync State
  const [isLiveConnected, setIsLiveConnected] = useState<boolean>(true);

  // Active Tab: 'selection' (책선정) | 'reading' (독서현황) | 'reviews' (한줄평) | 'wrapup' (모임후기) | 'archive' (지난모임)
  const [currentTab, setCurrentTab] = useState<TabType>('selection');

  // Modals
  const [isRouletteOpen, setIsRouletteOpen] = useState(false);
  const [isNewRoundModalOpen, setIsNewRoundModalOpen] = useState(false);
  const [isMemberModalOpen, setIsMemberModalOpen] = useState(false);

  // 1. Connection Test & Real-time status
  useEffect(() => {
    testFirestoreConnection().then((connected) => {
      setIsLiveConnected(connected);
    });
  }, []);

  // 2. Real-Time Subscriptions to Firestore Collections
  useEffect(() => {
    // Seed initial structure ONLY if server genuinely has empty collections
    initializeFirestoreIfEmpty(getStoredMembers(), getStoredCurrentRound());

    // Members Subscription
    const unsubMembers = subscribeToMembers((remoteMembers) => {
      if (remoteMembers && remoteMembers.length > 0) {
        setMembers(remoteMembers);
      }
      setIsMembersLoaded(true);
    });

    // Current Round Subscription
    const unsubRound = subscribeToCurrentRound((remoteRound) => {
      if (remoteRound) {
        setCurrentRound(remoteRound);
      }
      setIsRoundLoaded(true);
    });

    // Past Archive Subscription
    const unsubArchive = subscribeToArchive((remoteArchive) => {
      setArchive(remoteArchive);
      setIsArchiveLoaded(true);
    });

    return () => {
      unsubMembers();
      unsubRound();
      unsubArchive();
    };
  }, []);

  // Sync state to local storage cache ONLY after remote data has loaded
  useEffect(() => {
    if (isMembersLoaded) {
      saveMembers(members);
    }
  }, [members, isMembersLoaded]);

  useEffect(() => {
    if (isRoundLoaded) {
      saveCurrentRound(currentRound);
    }
  }, [currentRound, isRoundLoaded]);

  useEffect(() => {
    if (isArchiveLoaded) {
      saveArchive(archive);
    }
  }, [archive, isArchiveLoaded]);

  // Auto-reconcile ONLY AFTER all Firestore streams are loaded, using targeted updateDoc patches
  useEffect(() => {
    if (!isFirestoreReady || members.length === 0) return;

    const patch: Record<string, unknown> = {};
    const totalPages = currentRound.selectedBook?.pageCount || 280;
    const mergedProgresses: Record<string, MemberReadingProgress> = { ...currentRound.progresses };
    let nextRoundNumber = currentRound.roundNumber;
    let hasDiff = false;

    if (archive.length > 0) {
      const highestArchived = archive.reduce((max, r) => Math.max(max, r.roundNumber), 0);
      if (currentRound.roundNumber <= highestArchived) {
        nextRoundNumber = highestArchived + 1;
        patch.roundNumber = nextRoundNumber;
        hasDiff = true;
      }
    }

    members.forEach((m) => {
      if (!mergedProgresses[m.id]) {
        const newProg: MemberReadingProgress = {
          memberId: m.id,
          memberName: m.name,
          state: 'not_started',
          currentPage: 0,
          totalPage: totalPages,
          percentage: 0,
          updatedAt: currentRound.selectedAt || new Date().toISOString(),
        };
        mergedProgresses[m.id] = newProg;
        patch[`progresses.${m.id}`] = newProg;
        hasDiff = true;
      } else if (mergedProgresses[m.id].memberName !== m.name) {
        const updatedProg: MemberReadingProgress = {
          ...mergedProgresses[m.id],
          memberName: m.name,
        };
        mergedProgresses[m.id] = updatedProg;
        patch[`progresses.${m.id}`] = updatedProg;
        hasDiff = true;
      }
    });

    if (!hasDiff) return;

    setCurrentRound((prev) => ({
      ...prev,
      roundNumber: nextRoundNumber,
      progresses: mergedProgresses,
    }));
    updateCurrentRoundFieldsInFirestore(patch).catch((err) =>
      console.error('Failed to auto-sync targeted round fields:', err)
    );
  }, [
    isFirestoreReady,
    members,
    archive,
    currentRound.roundNumber,
    currentRound.selectedBook?.id,
    currentRound.status,
    currentRound.progresses,
    currentRound.selectedAt,
  ]);

  const handleSelectMember = (id: string) => {
    setCurrentMemberIdState(id);
    setCurrentUserId(id);
  };

  const currentMember =
    members.find((m) => m.id === currentMemberId) ||
    members[0] || {
      id: 'm1',
      name: '모임장',
      avatarColor: '#EA580C',
      isAdmin: true,
    };

  // Check if current user is admin
  const isUserAdmin = !!currentMember.isAdmin;

  // Real-time Firestore sync on every action without requiring login
  const executeWithSync = async (
    localUpdate: () => void,
    remoteSync: () => Promise<void>
  ) => {
    if (!isFirestoreReady) return;

    // 1. Optimistic local update for instant snappy UI
    localUpdate();

    // 2. Direct cloud Firestore save (broadcasts to all other devices in real-time)
    try {
      await remoteSync();
    } catch (err) {
      console.error('Remote cloud sync error:', err);
    }
  };

  // 1. Roulette Book Selection Confirmation
  const handleConfirmSelectedBook = (selected: BookCandidate) => {
    const dates = calculateReadingDates(new Date().toISOString());

    const initialProgresses: Record<string, MemberReadingProgress> = {};
    members.forEach((m) => {
      initialProgresses[m.id] = {
        memberId: m.id,
        memberName: m.name,
        state: 'not_started',
        currentPage: 0,
        totalPage: selected.pageCount || 280,
        percentage: 0,
        updatedAt: new Date().toISOString(),
      };
    });

    const updatedRound: CurrentRound = {
      ...currentRound,
      status: 'reading',
      selectedBook: selected,
      selectedByMemberId: selected.memberId,
      selectedByMemberName: selected.memberName,
      selectedAt: dates.selectionDate,
      readingStartDate: dates.startDate,
      readingEndDate: dates.endDate,
      progresses: initialProgresses,
      reviews: [],
      comments: [],
      coffeePenaltyWinners: [],
      coffeePenaltyDetermined: false,
    };

    executeWithSync(
      () => {
        setCurrentRound(updatedRound);
        setCurrentTab('reading');
      },
      () => saveCurrentRoundToFirestore(updatedRound)
    );
  };

  // 2. Candidate Update / Nomination (Transactional)
  const handleUpdateCandidate = (candidate: BookCandidate) => {
    const existsById = currentRound.candidates.some((c) => c.id === candidate.id);
    const existsByMember = currentRound.candidates.some((c) => c.memberId === candidate.memberId);
    const updatedCandidates = existsById
      ? currentRound.candidates.map((c) => (c.id === candidate.id ? candidate : c))
      : existsByMember
      ? currentRound.candidates.map((c) => (c.memberId === candidate.memberId ? candidate : c))
      : [...currentRound.candidates, candidate];

    executeWithSync(
      () =>
        setCurrentRound((prev) => {
          const isSelectedBook = prev.selectedBook?.id === candidate.id;
          if (!isSelectedBook) {
            return {
              ...prev,
              candidates: updatedCandidates,
            };
          }

          const newTotalPages = candidate.pageCount || 280;
          const pageCountChanged = (prev.selectedBook?.pageCount || 280) !== newTotalPages;
          let updatedProgresses = prev.progresses;

          if (pageCountChanged) {
            updatedProgresses = {};
            for (const [mid, prog] of Object.entries(prev.progresses)) {
              if (prog.state === 'completed') {
                updatedProgresses[mid] = {
                  ...prog,
                  currentPage: newTotalPages,
                  totalPage: newTotalPages,
                  percentage: 100,
                };
              } else {
                const curPage = Math.min(prog.currentPage || 0, newTotalPages);
                const pct = newTotalPages > 0 ? Math.round((curPage / newTotalPages) * 100) : 0;
                updatedProgresses[mid] = {
                  ...prog,
                  currentPage: curPage,
                  totalPage: newTotalPages,
                  percentage: pct,
                  state: curPage >= newTotalPages ? 'completed' : curPage > 0 ? 'reading' : 'not_started',
                };
              }
            }
          }

          return {
            ...prev,
            candidates: updatedCandidates,
            selectedBook: candidate,
            progresses: updatedProgresses,
          };
        }),
      () => upsertCandidateInFirestore(candidate)
    );
  };

  // 3. Update Current Member's Reading Progress (Targeted field update)
  const handleUpdateMyProgress = (prog: MemberReadingProgress) => {
    executeWithSync(
      () =>
        setCurrentRound((prev) => ({
          ...prev,
          progresses: {
            ...prev.progresses,
            [prog.memberId]: prog,
          },
        })),
      () => updateMemberProgressInFirestore(prog.memberId, prog)
    );
  };

  // 4. Add or Update Review (Transactional)
  const handleAddReview = (review: BookReview) => {
    const existingIndex = currentRound.reviews.findIndex((r) => r.memberId === review.memberId);
    const updatedReviews =
      existingIndex >= 0
        ? currentRound.reviews.map((r, idx) => (idx === existingIndex ? review : r))
        : [review, ...currentRound.reviews];

    executeWithSync(
      () =>
        setCurrentRound((prev) => ({
          ...prev,
          reviews: updatedReviews,
        })),
      () => upsertReviewInFirestore(review)
    );
  };

  // 5. Add Comment (Transactional)
  const handleAddComment = (comment: MeetingComment) => {
    executeWithSync(
      () =>
        setCurrentRound((prev) => ({
          ...prev,
          comments: [comment, ...prev.comments],
        })),
      () => addCommentInFirestore(comment)
    );
  };

  const handleUpdateComment = (commentId: string, content: string) => {
    const editedTimeLabel = new Date().toLocaleTimeString('ko-KR', {
      hour: '2-digit',
      minute: '2-digit',
    });
    executeWithSync(
      () =>
        setCurrentRound((prev) => ({
          ...prev,
          comments: prev.comments.map((cm) =>
            cm.id === commentId ? { ...cm, content, updatedAt: editedTimeLabel } : cm
          ),
        })),
      () => updateCommentInFirestore(commentId, content, editedTimeLabel)
    );
  };

  const handleLikeComment = (commentId: string) => {
    executeWithSync(
      () =>
        setCurrentRound((prev) => ({
          ...prev,
          comments: prev.comments.map((cm) =>
            cm.id === commentId ? { ...cm, likes: cm.likes + 1 } : cm
          ),
        })),
      () => likeCommentInFirestore(commentId)
    );
  };

  // 6. Set Coffee Winners (Targeted update)
  const handleSetCoffeeWinners = (winners: string[]) => {
    const determined = winners.length > 0;
    executeWithSync(
      () =>
        setCurrentRound((prev) => ({
          ...prev,
          coffeePenaltyWinners: winners,
          coffeePenaltyDetermined: determined,
        })),
      () =>
        updateCurrentRoundFieldsInFirestore({
          coffeePenaltyWinners: winners,
          coffeePenaltyDetermined: determined,
        })
    );
  };

  // 6-1. Update Reading Period Dates (Admin Only, Targeted update)
  const handleUpdateReadingDates = (readingStartDate: string, readingEndDate: string) => {
    if (!isUserAdmin) return;
    executeWithSync(
      () =>
        setCurrentRound((prev) => ({
          ...prev,
          readingStartDate,
          readingEndDate,
        })),
      () =>
        updateCurrentRoundFieldsInFirestore({
          readingStartDate,
          readingEndDate,
        })
    );
  };

  // 7. Transition to Next Round
  const handleConfirmNewRound = (keptCandidateMemberIds: string[]) => {
    if (!currentRound.selectedBook) return;

    const totalRev = currentRound.reviews.length;
    const avgRating =
      totalRev > 0
        ? Number(
            (currentRound.reviews.reduce((acc, r) => acc + r.rating, 0) / totalRev).toFixed(1)
          )
        : 0;

    const completedCount = Object.values(currentRound.progresses).filter(
      (p) => p.state === 'completed'
    ).length;

    const newArchivedItem: ArchivedRound = {
      roundNumber: currentRound.roundNumber,
      selectedBook: currentRound.selectedBook,
      selectedByMemberName: currentRound.selectedByMemberName || currentRound.selectedBook.memberName,
      readingStartDate: currentRound.readingStartDate?.split('T')[0] || '',
      readingEndDate: currentRound.readingEndDate?.split('T')[0] || '',
      averageRating: avgRating,
      reviews: currentRound.reviews,
      coffeePenaltyWinners: currentRound.coffeePenaltyWinners || [],
      commentsCount: currentRound.comments.length,
      completedMembersCount: completedCount,
      totalMembersCount: members.length,
      archivedAt: new Date().toISOString(),
    };

    const nextCandidates: BookCandidate[] = currentRound.candidates
      .filter((c) => c.memberId !== currentRound.selectedBook?.memberId && keptCandidateMemberIds.includes(c.memberId))
      .map((c) => ({
        ...c,
        isKeptFromPrevious: true,
      }));

    const nextRound: CurrentRound = {
      roundNumber: currentRound.roundNumber + 1,
      status: 'selection',
      selectedBook: undefined,
      selectedByMemberId: undefined,
      selectedByMemberName: undefined,
      selectedAt: undefined,
      readingStartDate: undefined,
      readingEndDate: undefined,
      candidates: nextCandidates,
      progresses: {},
      reviews: [],
      comments: [],
      coffeePenaltyWinners: [],
      coffeePenaltyDetermined: false,
    };

    executeWithSync(
      () => {
        setArchive([newArchivedItem, ...archive]);
        setCurrentRound(nextRound);
        setCurrentTab('selection');
      },
      async () => {
        await saveArchiveToFirestore(newArchivedItem);
        await saveCurrentRoundToFirestore(nextRound);
      }
    );
  };

  // 8. Member Management (Add, Update, Delete)
  const handleAddMember = (newMem: Member) => {
    const totalPages = currentRound.selectedBook?.pageCount || 280;
    const newProgress: MemberReadingProgress = {
      memberId: newMem.id,
      memberName: newMem.name,
      state: 'not_started',
      currentPage: 0,
      totalPage: totalPages,
      percentage: 0,
      updatedAt: currentRound.selectedAt || new Date().toISOString(),
    };

    executeWithSync(
      () => {
        setMembers((prev) => [...prev, newMem]);
        setCurrentRound((prev) => ({
          ...prev,
          progresses: {
            ...prev.progresses,
            [newMem.id]: newProgress,
          },
        }));
        handleSelectMember(newMem.id);
      },
      async () => {
        await saveMemberToFirestore(newMem);
        await updateMemberProgressInFirestore(newMem.id, newProgress);
      }
    );
  };

  const handleUpdateMember = async (updated: Member) => {
    const prevMember = members.find((m) => m.id === updated.id);
    const oldName = prevMember?.name;

    const patch: Record<string, unknown> = {};
    let roundChanged = false;

    const nextProgresses = { ...currentRound.progresses };
    if (nextProgresses[updated.id] && nextProgresses[updated.id].memberName !== updated.name) {
      const updatedProg = {
        ...nextProgresses[updated.id],
        memberName: updated.name,
      };
      nextProgresses[updated.id] = updatedProg;
      patch[`progresses.${updated.id}`] = updatedProg;
      roundChanged = true;
    }

    let candidatesChanged = false;
    const nextCandidates = currentRound.candidates.map((c) => {
      if (c.memberId === updated.id && c.memberName !== updated.name) {
        candidatesChanged = true;
        roundChanged = true;
        return { ...c, memberName: updated.name };
      }
      return c;
    });
    if (candidatesChanged) patch.candidates = nextCandidates;

    let nextSelectedBook = currentRound.selectedBook;
    if (nextSelectedBook && nextSelectedBook.memberId === updated.id && nextSelectedBook.memberName !== updated.name) {
      nextSelectedBook = { ...nextSelectedBook, memberName: updated.name };
      patch.selectedBook = nextSelectedBook;
      roundChanged = true;
    }

    let nextSelectedByMemberName = currentRound.selectedByMemberName;
    if (currentRound.selectedByMemberId === updated.id && nextSelectedByMemberName !== updated.name) {
      nextSelectedByMemberName = updated.name;
      patch.selectedByMemberName = nextSelectedByMemberName;
      roundChanged = true;
    }

    let reviewsChanged = false;
    const nextReviews = currentRound.reviews.map((r) => {
      if (r.memberId === updated.id && r.memberName !== updated.name) {
        reviewsChanged = true;
        roundChanged = true;
        return { ...r, memberName: updated.name };
      }
      return r;
    });
    if (reviewsChanged) patch.reviews = nextReviews;

    let commentsChanged = false;
    const nextComments = currentRound.comments.map((cm) => {
      if (cm.memberId === updated.id && cm.memberName !== updated.name) {
        commentsChanged = true;
        roundChanged = true;
        return { ...cm, memberName: updated.name };
      }
      return cm;
    });
    if (commentsChanged) patch.comments = nextComments;

    let nextCoffeeWinners = currentRound.coffeePenaltyWinners;
    if (oldName && oldName !== updated.name && Array.isArray(nextCoffeeWinners) && nextCoffeeWinners.includes(oldName)) {
      nextCoffeeWinners = nextCoffeeWinners.map((w) => (w === oldName ? updated.name : w));
      patch.coffeePenaltyWinners = nextCoffeeWinners;
      roundChanged = true;
    }

    await executeWithSync(
      () => {
        setMembers((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
        if (roundChanged) {
          setCurrentRound((prev) => ({
            ...prev,
            progresses: nextProgresses,
            candidates: nextCandidates,
            selectedBook: nextSelectedBook,
            selectedByMemberName: nextSelectedByMemberName,
            reviews: nextReviews,
            comments: nextComments,
            coffeePenaltyWinners: nextCoffeeWinners,
          }));
        }
      },
      async () => {
        await saveMemberToFirestore(updated);
        if (roundChanged) {
          await updateCurrentRoundFieldsInFirestore(patch);
        }
      }
    );
  };

  const handleDeleteMember = (memberId: string) => {
    const remaining = members.filter((m) => m.id !== memberId);
    const updatedProgresses = { ...currentRound.progresses };
    delete updatedProgresses[memberId];

    executeWithSync(
      () => {
        setMembers(remaining);
        setCurrentRound((prev) => ({
          ...prev,
          progresses: updatedProgresses,
          candidates: prev.candidates.filter((c) => c.memberId !== memberId),
        }));
        if (currentMemberId === memberId && remaining.length > 0) {
          handleSelectMember(remaining[0].id);
        }
      },
      async () => {
        await deleteMemberFromFirestore(memberId);
        await removeMemberFromCurrentRoundInFirestore(memberId);
      }
    );
  };

  // 9. Direct Round Number Control (Admin)
  const handleSetCurrentRoundNumber = (newRoundNumber: number) => {
    if (newRoundNumber <= 0 || newRoundNumber === currentRound.roundNumber) return;
    executeWithSync(
      () =>
        setCurrentRound((prev) => ({
          ...prev,
          roundNumber: newRoundNumber,
        })),
      () => updateCurrentRoundFieldsInFirestore({ roundNumber: newRoundNumber })
    );
  };

  // 10. Past Archive Direct Management (Admin)
  const handleAddArchivedRound = (round: ArchivedRound) => {
    const exists = archive.some((r) => r.roundNumber === round.roundNumber);
    let updated: ArchivedRound[];
    if (exists) {
      updated = archive.map((r) => (r.roundNumber === round.roundNumber ? round : r));
    } else {
      updated = [round, ...archive].sort((a, b) => b.roundNumber - a.roundNumber);
    }

    // Auto-advance current round number if added archive round is >= current round
    const highestArchived = updated.reduce((max, r) => Math.max(max, r.roundNumber), 0);
    const shouldBumpRound = currentRound.roundNumber <= highestArchived;
    const bumpedRoundNumber = highestArchived + 1;

    executeWithSync(
      () => {
        setArchive(updated);
        if (shouldBumpRound) {
          setCurrentRound((prev) => ({
            ...prev,
            roundNumber: bumpedRoundNumber,
          }));
        }
      },
      async () => {
        await saveArchiveToFirestore(round);
        if (shouldBumpRound) {
          await updateCurrentRoundFieldsInFirestore({ roundNumber: bumpedRoundNumber });
        }
      }
    );
  };

  const handleUpdateArchivedRound = (round: ArchivedRound) => {
    executeWithSync(
      () => setArchive(archive.map((r) => (r.roundNumber === round.roundNumber ? round : r))),
      () => saveArchiveToFirestore(round)
    );
  };

  const handleDeleteArchivedRound = (roundNumber: number) => {
    executeWithSync(
      () => setArchive(archive.filter((r) => r.roundNumber !== roundNumber)),
      () => deleteArchiveFromFirestore(roundNumber)
    );
  };

  return (
    <div className="min-h-screen bg-[#FAF8F5] text-stone-900 flex flex-col font-sans">
      {/* Header with Title and Menu button (목록 표시) & Real-time Indicator */}
      <Header
        currentTab={currentTab}
        onSelectTab={setCurrentTab}
        members={members}
        currentMemberId={currentMember.id}
        onSelectMember={handleSelectMember}
        onOpenMemberModal={() => setIsMemberModalOpen(true)}
        currentRoundNum={currentRound.roundNumber}
        isLive={isLiveConnected}
      />

      {/* Main Viewport Container */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-3.5 sm:px-6 py-4 sm:py-8 space-y-5 sm:space-y-8 pb-24 md:pb-8">
        {!isFirestoreReady ? (
          <div className="bg-white rounded-3xl border border-orange-100 shadow-sm p-10 flex flex-col items-center justify-center text-center gap-3">
            <div className="w-8 h-8 rounded-full border-3 border-orange-200 border-t-orange-600 animate-spin" />
            <p className="text-sm font-bold text-stone-700">실시간 모임 데이터를 불러오는 중...</p>
          </div>
        ) : (
          <>
            {/* Hero Section: 북치고 장구치고 with Selected Book Spotlight */}
            <HeroBanner currentRound={currentRound} />

            {/* Tab Content: 책선정 / 독서현황 / 한줄평 / 모임후기 / 지난모임 */}
            {currentTab === 'selection' && (
              <Part1BookSelection
                currentRound={currentRound}
                currentMember={currentMember}
                onOpenRoulette={() => setIsRouletteOpen(true)}
                onUpdateCandidate={handleUpdateCandidate}
                onUpdateReadingDates={handleUpdateReadingDates}
                onGoToReading={() => setCurrentTab('reading')}
              />
            )}

            {currentTab === 'reading' && (
              <Part1ReadingPeriod
                key={`reading_${currentRound.roundNumber}_${currentRound.selectedBook?.id || 'none'}_${currentMember.id}`}
                currentRound={currentRound}
                currentMember={currentMember}
                members={members}
                onUpdateMyProgress={handleUpdateMyProgress}
                onUpdateReadingDates={handleUpdateReadingDates}
                onGoToReviews={() => setCurrentTab('reviews')}
                onGoToCoffee={() => setCurrentTab('wrapup')}
              />
            )}

            {currentTab === 'reviews' && (
              <Part2Reviews
                key={`reviews_${currentRound.roundNumber}_${currentRound.selectedBook?.id || 'none'}_${currentMember.id}`}
                currentRound={currentRound}
                currentMember={currentMember}
                onAddReview={handleAddReview}
                onGoToWrapup={() => setCurrentTab('wrapup')}
              />
            )}

            {currentTab === 'wrapup' && (
              <Part2MeetingWrapup
                currentRound={currentRound}
                currentMember={currentMember}
                allMembers={members}
                onAddComment={handleAddComment}
                onUpdateComment={handleUpdateComment}
                onLikeComment={handleLikeComment}
                onSetCoffeeWinners={handleSetCoffeeWinners}
                onStartNextRound={() => setIsNewRoundModalOpen(true)}
                onGoToReading={() => setCurrentTab('reading')}
              />
            )}

            {currentTab === 'archive' && (
              <PastRoundsArchive
                archive={archive}
                isAdmin={isUserAdmin}
                currentRoundNumber={currentRound.roundNumber}
                onSetCurrentRoundNumber={handleSetCurrentRoundNumber}
                onAddArchivedRound={handleAddArchivedRound}
                onUpdateArchivedRound={handleUpdateArchivedRound}
                onDeleteArchivedRound={handleDeleteArchivedRound}
                onGoToCurrentRound={() => setCurrentTab('reading')}
              />
            )}
          </>
        )}
      </main>

      {/* Footer in Warm Cream / Orange with safe mobile bottom margin */}
      <footer className="mt-auto border-t border-orange-100 bg-white pt-5 pb-24 md:py-6 text-xs text-stone-500">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-4">
          <div className="flex items-center gap-2">
            <span className="font-extrabold text-orange-600">북치고 장구치고</span>
            <span aria-hidden="true">·</span>
            <span>우리들의 독서 모임</span>
          </div>

          <div className="flex items-center gap-4">
            <button
              onClick={() => setIsMemberModalOpen(true)}
              className="hover:text-orange-600 transition-colors cursor-pointer"
            >
              모임 멤버 ({members.length}명)
            </button>
          </div>
        </div>
      </footer>

      {/* Roulette Modal */}
      <RouletteModal
        isOpen={isRouletteOpen}
        onClose={() => setIsRouletteOpen(false)}
        candidates={currentRound.candidates}
        onConfirmSelection={handleConfirmSelectedBook}
      />

      {/* Next Round Transition Modal */}
      <NewRoundModal
        isOpen={isNewRoundModalOpen}
        onClose={() => setIsNewRoundModalOpen(false)}
        currentRound={currentRound}
        allMembers={members}
        onConfirmNewRound={handleConfirmNewRound}
      />

      {/* Member Management Modal */}
      <MemberManagementModal
        isOpen={isMemberModalOpen}
        onClose={() => setIsMemberModalOpen(false)}
        members={members}
        onAddMember={handleAddMember}
        onUpdateMember={handleUpdateMember}
        onDeleteMember={handleDeleteMember}
        onSelectMember={handleSelectMember}
        currentMemberId={currentMember.id}
      />
    </div>
  );
}
