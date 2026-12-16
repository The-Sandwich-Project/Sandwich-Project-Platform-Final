import { createContext, useContext, type ReactNode } from 'react';
import { ChevronRight, Home } from 'lucide-react';
import { Link } from 'wouter';
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';

export interface BreadcrumbSegment {
  label: string;
  href?: string;
}

interface PageBreadcrumbsProps {
  segments: BreadcrumbSegment[];
  className?: string;
  /** Set only by DashboardBreadcrumbs, the shell's own trail. */
  fromShell?: boolean;
}

/**
 * True inside the dashboard shell's content area, where DashboardBreadcrumbs
 * already draws the trail above the page. A page's own <PageBreadcrumbs>
 * renders nothing there, so the trail never shows twice; the same page opened
 * on its own route still shows its breadcrumbs.
 */
const ShellBreadcrumbsContext = createContext(false);

export function ShellBreadcrumbsProvider({ children }: { children: ReactNode }) {
  return (
    <ShellBreadcrumbsContext.Provider value={true}>
      {children}
    </ShellBreadcrumbsContext.Provider>
  );
}

export function PageBreadcrumbs({ segments, className = '', fromShell = false }: PageBreadcrumbsProps) {
  const shellDrawsBreadcrumbs = useContext(ShellBreadcrumbsContext);
  if (shellDrawsBreadcrumbs && !fromShell) return null;

  return (
    <Breadcrumb className={`mb-4 ${className}`}>
      <BreadcrumbList>
        {/* Home/Dashboard link */}
        <BreadcrumbItem>
          <BreadcrumbLink asChild>
            <Link href="/dashboard" className="flex items-center gap-1.5 hover:text-primary transition-colors">
              <Home className="w-4 h-4" />
              <span>Home</span>
            </Link>
          </BreadcrumbLink>
        </BreadcrumbItem>

        {segments?.map((segment, index) => {
          const isLast = index === segments.length - 1;

          return (
            <div key={index} className="flex items-center gap-1.5">
              <BreadcrumbSeparator>
                <ChevronRight className="w-4 h-4" />
              </BreadcrumbSeparator>
              <BreadcrumbItem>
                {isLast || !segment.href ? (
                  <BreadcrumbPage>{segment.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink asChild>
                    <Link href={segment.href} className="hover:text-primary transition-colors cursor-pointer underline-offset-2 hover:underline">
                      {segment.label}
                    </Link>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </div>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
