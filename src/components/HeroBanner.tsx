import React from 'react';
import { CurrentRound } from '../types';

interface HeroBannerProps {
  currentRound: CurrentRound;
}

export const HeroBanner: React.FC<HeroBannerProps> = ({ currentRound }) => {
  const selectedBook = currentRound.selectedBook;

  const toYmd = (iso?: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso.split('T')[0];
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const getPeriodDaysCount = () => {
    if (!currentRound.readingStartDate || !currentRound.readingEndDate) return 14;
    const s = new Date(currentRound.readingStartDate);
    const e = new Date(currentRound.readingEndDate);
    const sDay = new Date(s.getFullYear(), s.getMonth(), s.getDate());
    const eDay = new Date(e.getFullYear(), e.getMonth(), e.getDate());
    return Math.max(1, Math.round((eDay.getTime() - sDay.getTime()) / (1000 * 60 * 60 * 24)) + 1);
  };

  const periodDays = getPeriodDaysCount();

  return (
    <div className="bg-gradient-to-br from-orange-50 via-white to-amber-50 rounded-2xl border border-orange-200/90 p-4 sm:p-6 shadow-xs">
      <div className="max-w-4xl mx-auto space-y-3.5 sm:space-y-4">
        {/* Compact Title Section */}
        <div className="text-center space-y-1">
          <div className="inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-full bg-orange-100 text-orange-800 text-[11px] sm:text-xs font-bold font-mono">
            <span>제 {currentRound.roundNumber}회차</span>
            <span aria-hidden="true">·</span>
            <span>
              {currentRound.status === 'selection'
                ? '책선정 단계'
                : currentRound.status === 'reading'
                ? periodDays === 14
                  ? '2주 독서 중'
                  : `${periodDays}일 독서 중`
                : '모임후기 작성'}
            </span>
          </div>

          <h1 className="text-xl sm:text-3xl font-black text-stone-900 tracking-tight flex items-center justify-center gap-2 pt-0.5">
            <span>🥁</span>
            <span className="text-orange-600">북치고 장구치고</span>
            <span>🪘</span>
          </h1>

          <p className="text-xs sm:text-sm text-stone-600 max-w-md mx-auto font-medium">
            우리들의 독서 모임
          </p>
        </div>

        {/* Current Round Selected Book Spotlight */}
        <div className="bg-white rounded-xl border border-orange-200/90 p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
          <div className="flex items-start sm:items-center gap-3">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-lg bg-orange-500 text-white flex items-center justify-center font-bold text-base sm:text-lg shrink-0 mt-0.5 sm:mt-0">
              📖
            </div>
            <div className="min-w-0">
              <span className="text-[10px] sm:text-[11px] font-bold text-orange-600 block">
                이번 {currentRound.roundNumber}회차 선정 도서
              </span>
              {selectedBook ? (
                <div className="text-sm sm:text-base font-extrabold text-stone-900 leading-snug">
                  『{selectedBook.title}』
                  <span className="text-xs font-normal text-stone-500 ml-1.5 inline-block">
                    {selectedBook.author} · 추천: {selectedBook.memberName}
                  </span>
                </div>
              ) : (
                <div className="text-xs text-stone-500">
                  아직 도서가 선정되지 않았습니다. 아래에서 룰렛을 돌려 선정해주세요!
                </div>
              )}
            </div>
          </div>

          {selectedBook && (
            <div className="flex items-center justify-between sm:justify-end gap-2 pt-2 sm:pt-0 border-t sm:border-t-0 border-orange-100 shrink-0">
              <span className="text-[11px] sm:text-xs text-stone-500 font-mono bg-stone-50 sm:bg-transparent px-2 py-1 sm:p-0 rounded-md">
                기간: {toYmd(currentRound.readingStartDate)} ~ {toYmd(currentRound.readingEndDate)}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
