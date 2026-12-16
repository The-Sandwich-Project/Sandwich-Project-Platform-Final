import { useMemo } from 'react';
import { PageBreadcrumbs, BreadcrumbSegment } from './page-breadcrumbs';
import { generateBreadcrumbs } from '@/lib/breadcrumb-utils';

interface DashboardBreadcrumbsProps {
  activeSection: string;
  additionalSegments?: BreadcrumbSegment[];
  className?: string;
}

/**
 * Breadcrumbs component specifically for dashboard sections
 * Automatically generates breadcrumbs based on the active section and navigation config
 */
export function DashboardBreadcrumbs({
  activeSection,
  additionalSegments = [],
  className,
}: DashboardBreadcrumbsProps) {
  const segments = useMemo(() => {
    return generateBreadcrumbs(activeSection, additionalSegments);
  }, [activeSection, additionalSegments]);

  // Don't show breadcrumbs on the main dashboard, or for a section the nav
  // doesn't know (the page then shows its own trail).
  if (segments.length === 0 || (activeSection === 'dashboard' && additionalSegments.length === 0)) {
    return null;
  }

  return <PageBreadcrumbs segments={segments} className={className} fromShell />;
}

/** Whether the shell draws a breadcrumb trail for this section. */
export function shellShowsBreadcrumbs(activeSection: string): boolean {
  return activeSection !== 'dashboard' && generateBreadcrumbs(activeSection).length > 0;
}
