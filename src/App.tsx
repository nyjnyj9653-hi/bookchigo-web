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
  resetAllDataToDefault,
} from './utils/storage';
import {
  testFirestoreConnection,
  subscribeToMembers,
  subscribeToCurrentRound,
  subscribeToArchive,
  saveCurrentRoundToFirestore,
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
    // Seed initial structure if empty
    initializeFirestoreIfEmpty(getStoredMembers(), getStoredCurrentRound());

    // Members Subscription
    const unsubMembers = subscribeToMembers((remoteMembers) => {
      if (remoteMembers && remoteMembers.length > 0) {
        setMembers(remoteMembers);
      }
    });

    // Current Round Subscription
    const unsubRound = subscribeToCurrentRound((remoteRound) => {
      if (remoteRound) {
        setCurrentRound(remoteRound);
      }
    });

    // Past Archive Subscription
    const unsubArchive = subscribeToArchive((remoteArchive) => {
      setArchive(remoteArchive);
      if (remoteArchive && remoteArchive.length > 0) {
        const highestArchived = remoteArchive.reduce((max, r) => Math.max(max, r.roundNumber), 0);
        setCurrentRound((prev) => {
          if (prev && prev.roundNumber <= highestArchived) {
            const bumped: CurrentRound = {
              ...prev,
              roundNumber: highestArchived + 1,
            };
            saveCurrentRoundToFirestore(bumped).catch((err) =>
              console.error('Failed to bump round number from archive:', err)
            );
            return bumped;
          }
          return prev;
        });
      }
    });

    return () => {
      unsubMembers();
      unsubRound();
      unsubArchive();
    };
  }, []);

  // Sync state to local storage fallback
  useEffect(() => {
    saveMembers(members);
  }, [members]);

  useEffect(() => {
    saveCurrentRound(currentRound);
  }, [currentRound]);

  useEffect(() => {
    saveArchive(archive);
  }, [archive]);

  // Auto-reconcile members with currentRound.progresses
  // Ensures that members added mid-round immediately have reading progress records
  useEffect(() => {
    if (members.length === 0) return;

    setCurrentRound((prev) => {
      const totalPages = prev.selectedBook?.pageCount || 280;
      let hasDiff = false;
      const mergedProgresses: Record<string, MemberReadingProgress> = { ...prev.progresses };

      members.forEach((m) => {
        if (!mergedProgresses[m.id]) {
          mergedProgresses[m.id] = {
            memberId: m.id,
            memberName: m.name,
            state: 'not_started',
            currentPage: 0,
            totalPage: totalPages,
            percentage: 0,
            updatedAt: prev.selectedAt || new Date().toISOString(),
          };
          hasDiff = true;
        } else if (mergedProgresses[m.id].memberName !== m.name) {
          mergedProgresses[m.id] = {
            ...mergedProgresses[m.id],
            memberName: m.name,
          };
          hasDiff = true;
        }
      });

      if (!hasDiff) return prev;

      const repairedRound: CurrentRound = {
        ...prev,
        progresses: mergedProgresses,
      };
      saveCurrentRoundToFirestore(repairedRound).catch((err) =>
        console.error('Failed to auto-sync progresses with members:', err)
      );
      return repairedRound;
    });
  }, [members, currentRound.selectedBook?.id, currentRound.status]);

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

  // 2. Candidate Update / Nomination
  const handleUpdateCandidate = (candidate: BookCandidate) => {
    const exists = currentRound.candidates.some((c) => c.memberId === candidate.memberId);
    let updatedCandidates: BookCandidate[];

    if (exists) {
      updatedCandidates = currentRound.candidates.map((c) =>
        c.memberId === candidate.memberId ? candidate : c
      );
    } else {
      updatedCandidates = [...currentRound.candidates, candidate];
    }

    const updatedRound: CurrentRound = {
      ...currentRound,
      candidates: updatedCandidates,
    };

    executeWithSync(
      () => setCurrentRound(updatedRound),
      () => saveCurrentRoundToFirestore(updatedRound)
    );
  };

  // 3. Update Current Member's Reading Progress
  const handleUpdateMyProgress = (prog: MemberReadingProgress) => {
    const updatedRound: CurrentRound = {
      ...currentRound,
      progresses: {
        ...currentRound.progresses,
        [prog.memberId]: prog,
      },
    };

    executeWithSync(
      () => setCurrentRound(updatedRound),
      () => saveCurrentRoundToFirestore(updatedRound)
    );
  };

  // 4. Add or Update Review
  const handleAddReview = (review: BookReview) => {
    const existingIndex = currentRound.reviews.findIndex((r) => r.memberId === review.memberId);
    let updatedReviews: BookReview[];

    if (existingIndex >= 0) {
      updatedReviews = [...currentRound.reviews];
      updatedReviews[existingIndex] = review;
    } else {
      updatedReviews = [review, ...currentRound.reviews];
    }

    const updatedRound: CurrentRound = {
      ...currentRound,
      reviews: updatedReviews,
    };

    executeWithSync(
      () => setCurrentRound(updatedRound),
      () => saveCurrentRoundToFirestore(updatedRound)
    );
  };

  // 5. Add Comment
  const handleAddComment = (comment: MeetingComment) => {
    const updatedRound: CurrentRound = {
      ...currentRound,
      comments: [comment, ...currentRound.comments],
    };

    executeWithSync(
      () => setCurrentRound(updatedRound),
      () => saveCurrentRoundToFirestore(updatedRound)
    );
  };

  const handleLikeComment = (commentId: string) => {
    const updatedRound: CurrentRound = {
      ...currentRound,
      comments: currentRound.comments.map((cm) =>
        cm.id === commentId ? { ...cm, likes: cm.likes + 1 } : cm
      ),
    };

    executeWithSync(
      () => setCurrentRound(updatedRound),
      () => saveCurrentRoundToFirestore(updatedRound)
    );
  };

  // 6. Set Coffee Winners
  const handleSetCoffeeWinners = (winners: string[]) => {
    const updatedRound: CurrentRound = {
      ...currentRound,
      coffeePenaltyWinners: winners,
      coffeePenaltyDetermined: winners.length > 0,
    };

    executeWithSync(
      () => setCurrentRound(updatedRound),
      () => saveCurrentRoundToFirestore(updatedRound)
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
    const updatedProgresses: Record<string, MemberReadingProgress> = {
      ...currentRound.progresses,
      [newMem.id]: {
        memberId: newMem.id,
        memberName: newMem.name,
        state: 'not_started',
        currentPage: 0,
        totalPage: totalPages,
        percentage: 0,
        updatedAt: currentRound.selectedAt || new Date().toISOString(),
      },
    };

    const updatedRound: CurrentRound = {
      ...currentRound,
      progresses: updatedProgresses,
    };

    executeWithSync(
      () => {
        setMembers([...members, newMem]);
        setCurrentRound(updatedRound);
        handleSelectMember(newMem.id);
      },
      async () => {
        await saveMemberToFirestore(newMem);
        await saveCurrentRoundToFirestore(updatedRound);
      }
    );
  };

  const handleUpdateMember = async (updated: Member) => {
    const prevMember = members.find((m) => m.id === updated.id);
    const oldName = prevMember?.name;

    let roundChanged = false;
    const nextProgresses = { ...currentRound.progresses };
    if (nextProgresses[updated.id] && nextProgresses[updated.id].memberName !== updated.name) {
      nextProgresses[updated.id] = {
        ...nextProgresses[updated.id],
        memberName: updated.name,
      };
      roundChanged = true;
    }

    const nextCandidates = currentRound.candidates.map((c) => {
      if (c.memberId === updated.id && c.memberName !== updated.name) {
        roundChanged = true;
        return { ...c, memberName: updated.name };
      }
      return c;
    });

    let nextSelectedBook = currentRound.selectedBook;
    if (nextSelectedBook && nextSelectedBook.memberId === updated.id && nextSelectedBook.memberName !== updated.name) {
      nextSelectedBook = { ...nextSelectedBook, memberName: updated.name };
      roundChanged = true;
    }

    let nextSelectedByMemberName = currentRound.selectedByMemberName;
    if (currentRound.selectedByMemberId === updated.id && nextSelectedByMemberName !== updated.name) {
      nextSelectedByMemberName = updated.name;
      roundChanged = true;
    }

    const nextReviews = currentRound.reviews.map((r) => {
      if (r.memberId === updated.id && r.memberName !== updated.name) {
        roundChanged = true;
        return { ...r, memberName: updated.name };
      }
      return r;
    });

    const nextComments = currentRound.comments.map((cm) => {
      if (cm.memberId === updated.id && cm.memberName !== updated.name) {
        roundChanged = true;
        return { ...cm, memberName: updated.name };
      }
      return cm;
    });

    let nextCoffeeWinners = currentRound.coffeePenaltyWinners;
    if (oldName && oldName !== updated.name && Array.isArray(nextCoffeeWinners) && nextCoffeeWinners.includes(oldName)) {
      nextCoffeeWinners = nextCoffeeWinners.map((w) => (w === oldName ? updated.name : w));
      roundChanged = true;
    }

    const updatedRound: CurrentRound = roundChanged
      ? {
          ...currentRound,
          progresses: nextProgresses,
          candidates: nextCandidates,
          selectedBook: nextSelectedBook,
          selectedByMemberName: nextSelectedByMemberName,
          reviews: nextReviews,
          comments: nextComments,
          coffeePenaltyWinners: nextCoffeeWinners,
        }
      : currentRound;

    await executeWithSync(
      () => {
        setMembers((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
        if (roundChanged) {
          setCurrentRound(updatedRound);
        }
      },
      async () => {
        await saveMemberToFirestore(updated);
        if (roundChanged) {
          await saveCurrentRoundToFirestore(updatedRound);
        }
      }
    );
  };

  const handleDeleteMember = (memberId: string) => {
    const remaining = members.filter((m) => m.id !== memberId);
    const updatedProgresses = { ...currentRound.progresses };
    delete updatedProgresses[memberId];

    const updatedRound: CurrentRound = {
      ...currentRound,
      progresses: updatedProgresses,
      candidates: currentRound.candidates.filter((c) => c.memberId !== memberId),
    };

    executeWithSync(
      () => {
        setMembers(remaining);
        setCurrentRound(updatedRound);
        if (currentMemberId === memberId && remaining.length > 0) {
          handleSelectMember(remaining[0].id);
        }
      },
      async () => {
        await deleteMemberFromFirestore(memberId);
        await saveCurrentRoundToFirestore(updatedRound);
      }
    );
  };

  // 9. Direct Round Number Control (Admin)
  const handleSetCurrentRoundNumber = (newRoundNumber: number) => {
    if (newRoundNumber <= 0 || newRoundNumber === currentRound.roundNumber) return;
    const updatedRound: CurrentRound = {
      ...currentRound,
      roundNumber: newRoundNumber,
    };
    executeWithSync(
      () => setCurrentRound(updatedRound),
      () => saveCurrentRoundToFirestore(updatedRound)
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
    let updatedRound = currentRound;
    if (currentRound.roundNumber <= highestArchived) {
      updatedRound = {
        ...currentRound,
        roundNumber: highestArchived + 1,
      };
    }

    executeWithSync(
      () => {
        setArchive(updated);
        if (updatedRound !== currentRound) {
          setCurrentRound(updatedRound);
        }
      },
      async () => {
        await saveArchiveToFirestore(round);
        if (updatedRound !== currentRound) {
          await saveCurrentRoundToFirestore(updatedRound);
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

  const handleResetData = () => {
    if (window.confirm('모든 데이터를 초기 기본 상태로 복원하시겠습니까?')) {
      resetAllDataToDefault();
      window.location.reload();
    }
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
        {/* Hero Section: 북치고 장구치고 with Selected Book Spotlight */}
        <HeroBanner currentRound={currentRound} />

        {/* Tab Content: 책선정 / 독서현황 / 한줄평 / 모임후기 / 지난모임 */}
        {currentTab === 'selection' && (
          <Part1BookSelection
            currentRound={currentRound}
            currentMember={currentMember}
            onOpenRoulette={() => setIsRouletteOpen(true)}
            onUpdateCandidate={handleUpdateCandidate}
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
      </main>

      {/* Footer in Warm Cream / Orange with safe mobile bottom margin */}
      <footer className="mt-auto border-t border-orange-100 bg-white pt-5 pb-24 md:py-6 text-xs text-stone-500">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-4">
          <div className="flex items-center gap-2">
            <span className="font-extrabold text-orange-600">북치고 장구치고</span>
            <span aria-hidden="true">·</span>
            <span>우리들의 독서 모임</span>
            {isLiveConnected && (
              <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 font-bold ml-2">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                <span>실시간 연동 활성</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-4">
            <button
              onClick={() => setIsMemberModalOpen(true)}
              className="hover:text-orange-600 transition-colors cursor-pointer"
            >
              모임 멤버 ({members.length}명)
            </button>
            <span aria-hidden="true">·</span>
            <button
              onClick={handleResetData}
              className="text-stone-400 hover:text-orange-600 transition-colors cursor-pointer"
              title="데이터를 최초 상태로 초기화"
            >
              데이터 초기화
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
