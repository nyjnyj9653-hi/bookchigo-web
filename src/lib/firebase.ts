import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut as firebaseSignOut,
  User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  getDocsFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  runTransaction,
  collection,
  onSnapshot,
  query,
  orderBy,
  Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  Member,
  CurrentRound,
  ArchivedRound,
  BookCandidate,
  MemberReadingProgress,
  BookReview,
  MeetingComment,
} from '../types';

// Initialize Firebase App
const app = initializeApp(firebaseConfig);

// CRITICAL: Must pass firestoreDatabaseId
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Connection Validation Test
export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Firestore is currently offline or connecting...');
      return false;
    }
    // Expected if doc doesn't exist, as long as server responded
    return true;
  }
}

// Auth Helpers
export async function signInWithGoogle(): Promise<User> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (err) {
    console.error('Google Sign In Error:', err);
    throw err;
  }
}

export async function logOut(): Promise<void> {
  try {
    await firebaseSignOut(auth);
  } catch (err) {
    console.error('Sign Out Error:', err);
    throw err;
  }
}

// Real-Time Subscriptions

// 1. Members Subscription
export function subscribeToMembers(
  callback: (members: Member[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const colRef = collection(db, 'members');
  return onSnapshot(
    colRef,
    (snapshot) => {
      const list: Member[] = [];
      snapshot.forEach((d) => {
        const data = d.data();
        list.push({
          id: d.id,
          name: data.name || '',
          avatarColor: data.avatarColor || '#EA580C',
          bio: data.bio || undefined,
          isAdmin: !!data.isAdmin,
        });
      });
      list.sort((a, b) => {
        if (a.isAdmin && !b.isAdmin) return -1;
        if (!a.isAdmin && b.isAdmin) return 1;
        return a.id.localeCompare(b.id);
      });
      callback(list);
    },
    (error) => {
      console.error('Members subscription error:', error);
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, 'members');
    }
  );
}

// Deeply remove undefined properties so Firestore setDoc/updateDoc never fails on optional fields
function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val !== undefined) {
        result[key] = stripUndefined(val);
      }
    }
    return result as T;
  }
  return value;
}

function normalizeCurrentRound(data: Record<string, unknown>): CurrentRound {
  return {
    ...(data as unknown as CurrentRound),
    candidates: Array.isArray(data.candidates) ? data.candidates : [],
    progresses:
      data.progresses && typeof data.progresses === 'object'
        ? (data.progresses as CurrentRound['progresses'])
        : {},
    reviews: Array.isArray(data.reviews) ? data.reviews : [],
    comments: Array.isArray(data.comments) ? data.comments : [],
    coffeePenaltyWinners: Array.isArray(data.coffeePenaltyWinners)
      ? data.coffeePenaltyWinners
      : [],
    coffeePenaltyDetermined: Boolean(data.coffeePenaltyDetermined),
  };
}

// 2. Current Round Subscription
export function subscribeToCurrentRound(
  callback: (round: CurrentRound | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const docRef = doc(db, 'rounds', 'current');
  return onSnapshot(
    docRef,
    (snapshot) => {
      if (snapshot.exists()) {
        callback(normalizeCurrentRound(snapshot.data() as Record<string, unknown>));
      } else {
        callback(null);
      }
    },
    (error) => {
      console.error('Current round subscription error:', error);
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.GET, 'rounds/current');
    }
  );
}

// 3. Past Archive Subscription
export function subscribeToArchive(
  callback: (archive: ArchivedRound[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'archive'), orderBy('roundNumber', 'desc'));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: ArchivedRound[] = [];
      snapshot.forEach((d) => {
        list.push(d.data() as ArchivedRound);
      });
      callback(list);
    },
    (error) => {
      console.error('Archive subscription error:', error);
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, 'archive');
    }
  );
}

// Mutators

// Full-document write: ONLY use when deliberately starting/resetting a round or confirming a newly selected book
export async function saveCurrentRoundToFirestore(round: CurrentRound): Promise<void> {
  const path = 'rounds/current';
  try {
    const cleanRound = stripUndefined({
      ...round,
      updatedAt: new Date().toISOString(),
    });
    await setDoc(doc(db, 'rounds', 'current'), cleanRound);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// Targeted field-level update: NEVER overwrites unrelated fields on rounds/current
export async function updateCurrentRoundFieldsInFirestore(
  fields: Record<string, unknown>
): Promise<void> {
  const path = 'rounds/current';
  try {
    const cleanFields = stripUndefined({
      ...fields,
      updatedAt: new Date().toISOString(),
    });
    await updateDoc(doc(db, 'rounds', 'current'), cleanFields);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateMemberProgressInFirestore(
  memberId: string,
  progress: MemberReadingProgress
): Promise<void> {
  const path = `rounds/current.progresses.${memberId}`;
  try {
    await updateDoc(doc(db, 'rounds', 'current'), {
      [`progresses.${memberId}`]: stripUndefined(progress),
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function upsertCandidateInFirestore(candidate: BookCandidate): Promise<void> {
  const path = 'rounds/current';
  const docRef = doc(db, 'rounds', 'current');
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists()) return;
      const data = normalizeCurrentRound(snap.data() as Record<string, unknown>);
      const existsById = data.candidates.some((c) => c.id === candidate.id);
      const existsByMember = data.candidates.some((c) => c.memberId === candidate.memberId);
      const nextCandidates = existsById
        ? data.candidates.map((c) => (c.id === candidate.id ? candidate : c))
        : existsByMember
        ? data.candidates.map((c) => (c.memberId === candidate.memberId ? candidate : c))
        : [...data.candidates, candidate];

      const updates: Record<string, unknown> = {
        candidates: stripUndefined(nextCandidates),
        updatedAt: new Date().toISOString(),
      };

      // If this candidate is currently selected as the round's winning book, sync selectedBook & progresses too
      if (data.selectedBook && data.selectedBook.id === candidate.id) {
        updates.selectedBook = stripUndefined(candidate);

        const newTotalPages = candidate.pageCount || 280;
        if ((data.selectedBook.pageCount || 280) !== newTotalPages && data.progresses) {
          const nextProgresses: Record<string, MemberReadingProgress> = {};
          for (const [mid, prog] of Object.entries(data.progresses)) {
            if (prog.state === 'completed') {
              nextProgresses[mid] = {
                ...prog,
                currentPage: newTotalPages,
                totalPage: newTotalPages,
                percentage: 100,
              };
            } else {
              const curPage = Math.min(prog.currentPage || 0, newTotalPages);
              const pct = newTotalPages > 0 ? Math.round((curPage / newTotalPages) * 100) : 0;
              nextProgresses[mid] = {
                ...prog,
                currentPage: curPage,
                totalPage: newTotalPages,
                percentage: pct,
                state: curPage >= newTotalPages ? 'completed' : curPage > 0 ? 'reading' : 'not_started',
              };
            }
          }
          updates.progresses = stripUndefined(nextProgresses);
        }
      }

      tx.update(docRef, updates);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function upsertReviewInFirestore(review: BookReview): Promise<void> {
  const path = 'rounds/current';
  const docRef = doc(db, 'rounds', 'current');
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists()) return;
      const data = normalizeCurrentRound(snap.data() as Record<string, unknown>);
      const existingIndex = data.reviews.findIndex((r) => r.memberId === review.memberId);
      const nextReviews =
        existingIndex >= 0
          ? data.reviews.map((r, idx) => (idx === existingIndex ? review : r))
          : [review, ...data.reviews];
      tx.update(docRef, {
        reviews: stripUndefined(nextReviews),
        updatedAt: new Date().toISOString(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function addCommentInFirestore(comment: MeetingComment): Promise<void> {
  const path = 'rounds/current';
  const docRef = doc(db, 'rounds', 'current');
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists()) return;
      const data = normalizeCurrentRound(snap.data() as Record<string, unknown>);
      tx.update(docRef, {
        comments: stripUndefined([comment, ...data.comments]),
        updatedAt: new Date().toISOString(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateCommentInFirestore(
  commentId: string,
  content: string,
  editedTimeLabel: string
): Promise<void> {
  const path = 'rounds/current';
  const docRef = doc(db, 'rounds', 'current');
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists()) return;
      const data = normalizeCurrentRound(snap.data() as Record<string, unknown>);
      const nextComments = data.comments.map((cm) =>
        cm.id === commentId ? { ...cm, content, updatedAt: editedTimeLabel } : cm
      );
      tx.update(docRef, {
        comments: stripUndefined(nextComments),
        updatedAt: new Date().toISOString(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function likeCommentInFirestore(commentId: string): Promise<void> {
  const path = 'rounds/current';
  const docRef = doc(db, 'rounds', 'current');
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists()) return;
      const data = normalizeCurrentRound(snap.data() as Record<string, unknown>);
      const nextComments = data.comments.map((cm) =>
        cm.id === commentId ? { ...cm, likes: (cm.likes || 0) + 1 } : cm
      );
      tx.update(docRef, {
        comments: stripUndefined(nextComments),
        updatedAt: new Date().toISOString(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeMemberFromCurrentRoundInFirestore(memberId: string): Promise<void> {
  const path = 'rounds/current';
  const docRef = doc(db, 'rounds', 'current');
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists()) return;
      const data = normalizeCurrentRound(snap.data() as Record<string, unknown>);
      const nextCandidates = data.candidates.filter((c) => c.memberId !== memberId);
      tx.update(docRef, {
        [`progresses.${memberId}`]: deleteField(),
        candidates: stripUndefined(nextCandidates),
        updatedAt: new Date().toISOString(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveMemberToFirestore(member: Member): Promise<void> {
  const path = `members/${member.id}`;
  try {
    await setDoc(
      doc(db, 'members', member.id),
      stripUndefined({
        id: member.id,
        name: member.name,
        avatarColor: member.avatarColor,
        bio: member.bio || '',
        isAdmin: !!member.isAdmin,
        updatedAt: new Date().toISOString(),
      }),
      { merge: true }
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteMemberFromFirestore(memberId: string): Promise<void> {
  const path = `members/${memberId}`;
  try {
    await deleteDoc(doc(db, 'members', memberId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveArchiveToFirestore(round: ArchivedRound): Promise<void> {
  const path = `archive/round_${round.roundNumber}`;
  try {
    await setDoc(doc(db, 'archive', `round_${round.roundNumber}`), stripUndefined(round), {
      merge: true,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteArchiveFromFirestore(roundNumber: number): Promise<void> {
  const path = `archive/round_${roundNumber}`;
  try {
    await deleteDoc(doc(db, 'archive', `round_${roundNumber}`));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// Initialize default data ONLY if the server genuinely has no existing documents
export async function initializeFirestoreIfEmpty(
  initialMembers: Member[],
  initialRound: CurrentRound
): Promise<void> {
  try {
    const roundSnap = await getDocFromServer(doc(db, 'rounds', 'current'));
    if (!roundSnap.exists()) {
      await setDoc(doc(db, 'rounds', 'current'), stripUndefined(initialRound));
    }

    const membersSnap = await getDocsFromServer(collection(db, 'members'));
    if (membersSnap.empty) {
      for (const mem of initialMembers) {
        await setDoc(doc(db, 'members', mem.id), stripUndefined(mem));
      }
    }
  } catch (e) {
    console.warn('Initial seeding check skipped (offline or server unreachable):', e);
  }
}
