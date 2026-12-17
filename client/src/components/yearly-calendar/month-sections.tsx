import React, { useCallback, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit2,
  GraduationCap,
  PartyPopper,
  Sparkles,
  Trash2,
} from 'lucide-react';

// localStorage key prefix for which sections are collapsed. Versioned so we
// can safely re-default in the future without users carrying old state.
// The full key includes a per-card scope (e.g. `2026-1` for Jan 2026) so
// collapsing External Factors in January doesn't affect February.
const SECTION_COLLAPSE_KEY_PREFIX = 'yearlyCalendar.monthSection.collapsed.v2';

function collapseKeyFor(scopeKey: string): string {
  return `${SECTION_COLLAPSE_KEY_PREFIX}.${scopeKey}`;
}

function loadCollapsedSections(scopeKey: string): Set<string> {
  try {
    const raw = localStorage.getItem(collapseKeyFor(scopeKey));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((v): v is string => typeof v === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function persistCollapsedSections(scopeKey: string, next: Set<string>) {
  try {
    localStorage.setItem(collapseKeyFor(scopeKey), JSON.stringify(Array.from(next)));
  } catch {
    // localStorage disabled or full — fall back to in-session state.
  }
}

export type MonthSectionKey =
  | 'external'
  | 'tsp_activities'
  | 'planning_reminders'
  | 'leadership';

/** Filter chips aligned with the four month sections */
export type CalendarSectionChipKey = MonthSectionKey;

export const MONTH_SECTIONS: Array<{
  key: MonthSectionKey;
  label: string;
}> = [
  { key: 'external', label: 'External Factors' },
  { key: 'tsp_activities', label: 'TSP Activities' },
  { key: 'planning_reminders', label: 'Planning Reminders' },
  { key: 'leadership', label: 'Leadership Availability' },
];

export const RENDERABLE_TRACKED_CATEGORIES = new Set([
  'school_breaks',
  'school_markers',
  'religious_holidays',
  'holiday',
]);

/** Count tracked items that appear under External Factors (matches buildMonthSections). */
export function countRenderableTrackedItems(
  monthTrackedItems: Record<string, unknown[]>,
): number {
  let count = 0;
  for (const [category, items] of Object.entries(monthTrackedItems)) {
    if (!RENDERABLE_TRACKED_CATEGORIES.has(category) && category) continue;
    count += items.length;
  }
  return count;
}

export function yearlyItemSection(category: string): MonthSectionKey {
  switch (category) {
    case 'leadership_availability':
      return 'leadership';
    case 'event':
    case 'event-rush':
    case 'board':
    case 'staffing':
      return 'tsp_activities';
    case 'planning':
    case 'preparation':
    case 'action_item':
      return 'planning_reminders';
    case 'seasonal':
      return 'external';
    default:
      return 'planning_reminders';
  }
}

export function chipKeyForYearlyCategory(category: string): CalendarSectionChipKey {
  return yearlyItemSection(category);
}

export function chipKeyForTrackedCategory(_category: string): CalendarSectionChipKey {
  return 'external';
}

export interface YearlyCalendarItemRow {
  id: number;
  month: number;
  year: number;
  title: string;
  description: string | null;
  category: string;
  priority: string;
  startDate: string | null;
  endDate: string | null;
  isRecurring: boolean;
  isCompleted: boolean;
}

export interface TrackedCalendarItemRow {
  id: number;
  category: string;
  title: string;
  startDate: string;
  endDate: string;
  notes: string | null;
  metadata: {
    type?: string;
    districts?: string[];
    academicYear?: string | null;
    originalId?: string;
    tradition?: string;
  };
}

interface MonthSectionsProps<
  TYearly extends YearlyCalendarItemRow = YearlyCalendarItemRow,
  TTracked extends TrackedCalendarItemRow = TrackedCalendarItemRow,
> {
  monthItems: TYearly[];
  monthTrackedItems: Record<string, TTracked[]>;
  categoryColors: Record<string, string>;
  priorityColors: Record<string, string>;
  formatDateRange: (start: string, end: string) => string;
  formatDateRangeWithWeekday: (start: string, end: string) => string;
  canEditAll: boolean;
  canEditItem: (item: TYearly) => boolean;
  canDeleteItem: (item: TYearly) => boolean;
  onEditYearly: (item: TYearly) => void;
  onToggleComplete: (item: TYearly) => void;
  onDeleteYearly: (id: number) => void;
  onCopyYearly: (id: number) => void;
  onEditTracked: (item: TTracked) => void;
  onDeleteTracked: (item: TTracked) => void;
  /**
   * Scopes the section-collapse state in localStorage. Pass something
   * unique per card (e.g. `2026-1`) so collapsing External Factors in
   * January doesn't affect any other month. Falls back to `'global'` when
   * omitted, which collapses every card together.
   */
  scopeKey?: string;
}

function buildMonthSections<
  TYearly extends YearlyCalendarItemRow,
  TTracked extends TrackedCalendarItemRow,
>(
  monthItems: TYearly[],
  monthTrackedItems: Record<string, TTracked[]>,
) {
  const sections: Record<
    MonthSectionKey,
    { yearly: TYearly[]; tracked: TTracked[] }
  > = {
    external: { yearly: [], tracked: [] },
    tsp_activities: { yearly: [], tracked: [] },
    planning_reminders: { yearly: [], tracked: [] },
    leadership: { yearly: [], tracked: [] },
  };

  for (const item of monthItems) {
    sections[yearlyItemSection(item.category)].yearly.push(item);
  }

  for (const [category, items] of Object.entries(monthTrackedItems)) {
    if (!RENDERABLE_TRACKED_CATEGORIES.has(category) && category) continue;
    sections.external.tracked.push(...items);
  }

  sections.external.tracked.sort(
    (a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime(),
  );

  return sections;
}

/**
 * Map a tracked external-factor item to its visual treatment.
 * School breaks (carry a districts list) get a slate/blue card with a
 * graduation cap. Religious holidays (carry a tradition) get the neutral pale tint with
 * sparkles. Everything else (federal holidays / observances) gets warm
 * amber with party popper. This gives External Factors visual weight that
 * matches the colored TSP Activity cards next to them.
 */
function trackedItemStyle<TTracked extends TrackedCalendarItemRow>(item: TTracked) {
  const districts = item.metadata?.districts || [];
  const tradition = item.metadata?.tradition;
  if (districts.length > 0) {
    return {
      kind: 'school' as const,
      borderClass: 'border-l-4 border-l-sky-500 border-sky-200',
      iconBg: 'bg-sky-100 text-sky-700',
      Icon: GraduationCap,
      label: 'School',
    };
  }
  if (tradition) {
    return {
      kind: 'religious' as const,
      borderClass: 'border-l-4 border-l-brand-light-blue border-brand-light-blue/50',
      iconBg: 'bg-brand-tint text-brand-ink',
      Icon: Sparkles,
      label: tradition,
    };
  }
  return {
    kind: 'holiday' as const,
    borderClass: 'border-l-4 border-l-amber-500 border-amber-200',
    iconBg: 'bg-amber-100 text-amber-700',
    Icon: PartyPopper,
    label: 'Holiday',
  };
}

const YEARLY_CATEGORY_LABELS: Record<string, string> = {
  action_item: 'Action Item',
  event: 'Event',
  board: 'Board',
  staffing: 'Staffing',
  preparation: 'Preparation',
  'event-rush': 'Event Rush',
  planning: 'Planning',
  leadership_availability: 'Leadership',
  seasonal: 'Seasonal',
  other: 'Other',
};

function trackedItemBadge<TTracked extends TrackedCalendarItemRow>(item: TTracked) {
  const districts = item.metadata?.districts || [];
  const style = trackedItemStyle(item);
  if (style.kind === 'school') {
    return (
      <Badge
        variant="outline"
        className="text-sm px-1.5 py-0 bg-sky-50 text-sky-700 border-sky-200 shrink-0"
      >
        {districts[0] || 'School'}
      </Badge>
    );
  }
  if (style.kind === 'religious') {
    return (
      <Badge
        variant="outline"
        className="text-sm px-1.5 py-0 bg-brand-tint text-brand-ink border-brand-light-blue/50 shrink-0"
      >
        {style.label}
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="text-sm px-1.5 py-0 bg-amber-50 text-amber-700 border-amber-200 shrink-0"
    >
      Holiday
    </Badge>
  );
}

function ItemExpandChevron({ expanded }: { expanded: boolean }) {
  return expanded ? (
    <ChevronDown className="h-3.5 w-3.5 text-gray-400 shrink-0 mt-0.5" aria-hidden="true" />
  ) : (
    <ChevronRight className="h-3.5 w-3.5 text-gray-400 shrink-0 mt-0.5" aria-hidden="true" />
  );
}

function TrackedItemLine<TTracked extends TrackedCalendarItemRow>({
  item,
  formatDateRange,
  canEditAll,
  onEditTracked,
  onDeleteTracked,
  isExpanded,
  onToggle,
}: {
  item: TTracked;
  formatDateRange: (start: string, end: string) => string;
  canEditAll: boolean;
  onEditTracked: (item: TTracked) => void;
  onDeleteTracked: (item: TTracked) => void;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const districts = item.metadata?.districts || [];
  const style = trackedItemStyle(item);
  const Icon = style.Icon;

  return (
    <li
      className={`group/tr rounded-md border bg-white dark:bg-gray-900 ${style.borderClass} ${
        isExpanded ? 'p-2.5' : 'p-0'
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isExpanded}
        className={`w-full text-left flex items-start gap-1.5 ${
          isExpanded
            ? 'mb-2'
            : 'p-2 hover:bg-gray-50/80 dark:hover:bg-gray-800/50 rounded-md transition-colors'
        }`}
      >
        <ItemExpandChevron expanded={isExpanded} />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 leading-snug truncate">
            {item.title}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
            <span className="text-sm font-semibold text-[#236383]">
              {formatDateRange(item.startDate, item.endDate)}
            </span>
            {trackedItemBadge(item)}
          </div>
        </div>
      </button>
      {isExpanded && (
        <div className="flex items-start gap-2.5">
          <div
            className={`mt-0.5 w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${style.iconBg}`}
            aria-hidden="true"
          >
            <Icon className="h-4 w-4" />
          </div>
          <div className="flex-1 min-w-0">
            {districts.length > 0 && (
              <div className="flex flex-wrap gap-1 mb-1.5">
                {districts.map((district) => (
                  <Badge
                    key={district}
                    variant="outline"
                    className="text-sm px-1.5 py-0 bg-sky-50 text-sky-700 border-sky-200"
                  >
                    {district}
                  </Badge>
                ))}
              </div>
            )}
            {item.notes && (
              <p className="text-sm text-gray-600 dark:text-gray-400 leading-snug">
                {item.notes}
              </p>
            )}
          </div>
          {canEditAll && (
            <div className="opacity-0 group-hover/tr:opacity-100 flex gap-0.5 shrink-0">
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0"
                onClick={(e) => {
                  e.stopPropagation();
                  onEditTracked(item);
                }}
              >
                <Edit2 className="h-3 w-3" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 text-red-500"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteTracked(item);
                }}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function YearlyItemLine<TYearly extends YearlyCalendarItemRow>({
  item,
  categoryColors,
  priorityColors,
  formatDateRangeWithWeekday,
  canEdit,
  canDelete,
  onEditYearly,
  onToggleComplete,
  onDeleteYearly,
  onCopyYearly,
  isExpanded,
  onToggle,
}: {
  item: TYearly;
  categoryColors: Record<string, string>;
  priorityColors: Record<string, string>;
  formatDateRangeWithWeekday: (start: string, end: string) => string;
  canEdit: boolean;
  canDelete: boolean;
  onEditYearly: (item: TYearly) => void;
  onToggleComplete: (item: TYearly) => void;
  onDeleteYearly: (id: number) => void;
  onCopyYearly: (id: number) => void;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const categoryClass = categoryColors[item.category] || categoryColors.other;
  const categoryLabel = YEARLY_CATEGORY_LABELS[item.category] || item.category;

  return (
    <li
      className={`rounded-md border ${
        item.isCompleted ? 'opacity-60 bg-gray-50 dark:bg-gray-800' : 'bg-white dark:bg-gray-900'
      } ${categoryClass} ${isExpanded ? 'p-2.5' : 'p-0'}`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isExpanded}
        className={`w-full text-left flex items-start gap-1.5 ${
          isExpanded
            ? 'mb-2'
            : 'p-2 hover:bg-gray-50/80 dark:hover:bg-gray-800/50 rounded-md transition-colors'
        }`}
      >
        <ItemExpandChevron expanded={isExpanded} />
        <div className="flex-1 min-w-0">
          <p
            className={`text-sm font-semibold truncate ${
              item.isCompleted ? 'line-through text-gray-600' : 'text-gray-900 dark:text-gray-100'
            }`}
          >
            {item.isCompleted && (
              <CheckCircle2 className="h-3.5 w-3.5 text-green-600 inline mr-1 -mt-0.5" aria-hidden="true" />
            )}
            {item.title}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
            {item.startDate && (
              <span className="text-sm font-semibold text-[#236383]">
                {formatDateRangeWithWeekday(item.startDate, item.endDate || item.startDate)}
              </span>
            )}
            <Badge variant="outline" className={`text-sm px-1.5 py-0 shrink-0 ${categoryClass}`}>
              {categoryLabel}
            </Badge>
          </div>
        </div>
      </button>
      {isExpanded && (
        <>
          {item.description && (
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-2 leading-snug px-1">
              {item.description}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1.5 mb-2 px-1">
            <span
              className={`text-sm font-medium ${priorityColors[item.priority] || priorityColors.medium}`}
            >
              {item.priority} priority
            </span>
            {item.isRecurring && (
              <Badge variant="outline" className="text-sm px-1.5 py-0">
                Recurring
              </Badge>
            )}
          </div>
          {(canEdit || canDelete) && (
            <div className="flex items-center gap-1 pt-2 border-t border-gray-200 dark:border-gray-700">
              {canEdit && item.category === 'action_item' && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleComplete(item);
                  }}
                >
                  {item.isCompleted ? 'Undo' : 'Complete'}
                </Button>
              )}
              {canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEditYearly(item);
                  }}
                >
                  <Edit2 className="h-3 w-3" />
                </Button>
              )}
              {canDelete && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-sm text-red-600"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteYearly(item.id);
                  }}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
              {canEdit && item.isRecurring && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCopyYearly(item.id);
                  }}
                >
                  <Copy className="h-3 w-3" />
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </li>
  );
}

export function MonthSectionsContent<
  TYearly extends YearlyCalendarItemRow = YearlyCalendarItemRow,
  TTracked extends TrackedCalendarItemRow = TrackedCalendarItemRow,
>({
  monthItems,
  monthTrackedItems,
  categoryColors,
  priorityColors,
  formatDateRange,
  formatDateRangeWithWeekday,
  canEditAll,
  canEditItem,
  canDeleteItem,
  onEditYearly,
  onToggleComplete,
  onDeleteYearly,
  onCopyYearly,
  onEditTracked,
  onDeleteTracked,
  scopeKey = 'global',
}: MonthSectionsProps<TYearly, TTracked>) {
  const sections = buildMonthSections(monthItems, monthTrackedItems);

  // Section collapse state — defaults to all-open (empty set) and persists
  // per-scope (e.g. per month/year card) so each month remembers its own
  // open/closed state independently.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsedSections(scopeKey));

  // If the parent swaps in a different scope (e.g. selectedYear changes
  // and the same card is reused), re-read state for the new scope so we
  // don't bleed January's state into February.
  React.useEffect(() => {
    setCollapsed(loadCollapsedSections(scopeKey));
  }, [scopeKey]);

  const toggleSection = useCallback(
    (key: string) => {
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        persistCollapsedSections(scopeKey, next);
        return next;
      });
    },
    [scopeKey],
  );

  // Individual item cards default collapsed (title + date + badge only).
  const [expandedItems, setExpandedItems] = useState<Set<string>>(() => new Set());

  React.useEffect(() => {
    setExpandedItems(new Set());
  }, [scopeKey]);

  const toggleItem = useCallback((itemKey: string) => {
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(itemKey)) next.delete(itemKey);
      else next.add(itemKey);
      return next;
    });
  }, []);

  return (
    <div className="space-y-2">
      {MONTH_SECTIONS.map(({ key, label }) => {
        const { yearly, tracked } = sections[key];
        if (yearly.length === 0 && tracked.length === 0) return null;
        const isOpen = !collapsed.has(key);
        const itemCount = yearly.length + tracked.length;
        const sectionId = `month-section-${key}`;

        return (
          <section key={key}>
            <button
              type="button"
              onClick={() => toggleSection(key)}
              aria-expanded={isOpen}
              aria-controls={sectionId}
              className="w-full flex items-center gap-1.5 py-1.5 px-1 text-left rounded hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
              data-testid={`toggle-${key}`}
            >
              {isOpen ? (
                <ChevronDown className="h-3.5 w-3.5 text-gray-500" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-gray-500" aria-hidden="true" />
              )}
              <h4 className="text-sm font-bold uppercase tracking-wide text-gray-700 dark:text-gray-300 m-0">
                {label}
              </h4>
              <span className="text-sm font-medium text-gray-500 bg-gray-100 dark:bg-gray-800 px-1.5 py-0.5 rounded-full ml-1">
                {itemCount}
              </span>
            </button>
            {isOpen && (
              <ul id={sectionId} className="space-y-1 list-none m-0 p-0 mt-1">
                {tracked.map((item) => {
                  const itemKey = `tracked-${item.id}`;
                  return (
                    <TrackedItemLine
                      key={itemKey}
                      item={item}
                      formatDateRange={formatDateRange}
                      canEditAll={canEditAll}
                      onEditTracked={onEditTracked}
                      onDeleteTracked={onDeleteTracked}
                      isExpanded={expandedItems.has(itemKey)}
                      onToggle={() => toggleItem(itemKey)}
                    />
                  );
                })}
                {yearly.map((item) => {
                  const itemKey = `yearly-${item.id}`;
                  return (
                    <YearlyItemLine
                      key={itemKey}
                      item={item}
                      categoryColors={categoryColors}
                      priorityColors={priorityColors}
                      formatDateRangeWithWeekday={formatDateRangeWithWeekday}
                      canEdit={canEditItem(item)}
                      canDelete={canDeleteItem(item)}
                      onEditYearly={onEditYearly}
                      onToggleComplete={onToggleComplete}
                      onDeleteYearly={onDeleteYearly}
                      onCopyYearly={onCopyYearly}
                      isExpanded={expandedItems.has(itemKey)}
                      onToggle={() => toggleItem(itemKey)}
                    />
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
