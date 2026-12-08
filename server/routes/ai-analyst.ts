import { randomUUID } from 'crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import OpenAI from 'openai';
import { z } from 'zod';
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from 'openai/resources/chat/completions/completions';
import { PERMISSIONS } from '@shared/auth-utils';
import {
  aiAnalystRequestSchema,
  type AnalystDataset,
} from '@shared/ai-analyst-contract';
import { checkPermission } from '@shared/unified-auth-utils';
import { AuditLogger } from '../audit-logger';
import {
  formatAnalystRowsForModel,
  runAnalystQuery,
} from '../services/ai-analyst-query-runner';
import type { AnalystRelation } from '../services/ai-analyst-sql-guard';
import { normalizeAnalystFinalResponse } from '../services/ai-analyst-response';
import { logger } from '../utils/production-safe-logger';
import type { AuthenticatedRequest } from '../types/express';

const MAX_ANALYST_QUERY_ITERATIONS = 12;
const MAX_ANALYST_MODEL_TURNS = MAX_ANALYST_QUERY_ITERATIONS;

const queryToolInputSchema = z.object({
  sql: z.string().trim().min(1).max(12_000),
  purpose: z.string().trim().min(1).max(500),
});

const ANALYST_TOOLS: ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'run_analysis_query',
      description:
        'Run one read-only SQL query against the complete permitted event and collection records. ' +
        'Use this to inspect records, group data, compare periods, or test data quality. ' +
        'Only analyst_events and analyst_collections are available; query results are capped.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sql: {
            type: 'string',
            description:
              'One SELECT or WITH ... SELECT query using analyst_events and/or analyst_collections.',
          },
          purpose: {
            type: 'string',
            description: 'Brief statement of what the query investigates.',
          },
        },
        required: ['sql', 'purpose'],
      },
    },
  },
];

const aiAnalystRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `ai-analyst:${req.user?.id ?? 'unauthenticated'}`,
  handler: (req, res) => {
    logger.warn('AI analyst rate limit exceeded', { userId: req.user?.id });
    res.status(429).json({
      error:
        'Too many AI Analyst requests. Please wait a few minutes and try again.',
      code: 'RATE_LIMITED',
    });
  },
});

function getOpenAIClient(): OpenAI {
  // Uses our own OpenAI account (OPENAI_API_KEY), not the Replit AI Integrations proxy.
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is not configured.');
  }
  return new OpenAI({
    apiKey,
    timeout: 45_000,
    maxRetries: 0,
  });
}

function canUseAiAnalyst(user: AuthenticatedRequest['user']): boolean {
  return Boolean(
    user &&
    checkPermission(user, PERMISSIONS.AI_ANALYST_VIEW).granted &&
    checkPermission(user, PERMISSIONS.ANALYTICS_VIEW).granted
  );
}

function getAllowedRelations(
  user: NonNullable<AuthenticatedRequest['user']>
): ReadonlySet<AnalystRelation> {
  const allowed = new Set<AnalystRelation>();
  if (checkPermission(user, PERMISSIONS.EVENT_REQUESTS_VIEW).granted) {
    allowed.add('analyst_events');
  }
  if (checkPermission(user, PERMISSIONS.COLLECTIONS_VIEW).granted) {
    allowed.add('analyst_collections');
  }
  return allowed;
}

function getSystemPrompt(
  allowedRelations: ReadonlySet<AnalystRelation>
): string {
  const sources = [...allowedRelations];
  return `You are the Sandwich Project AI Analyst. Answer questions by investigating the complete authorized event and collection history using the run_analysis_query tool.

You may query only these approved read-only relations: ${sources.join(', ') || '(none)'}.

analyst_events contains all non-deleted event requests. Useful fields:
id, organization_name, department, organization_category, school_classification, status, created_at, status_changed_at, desired_event_date, scheduled_event_date, effective_event_date, date_flexible, is_confirmed, show_on_volunteer_hub, estimated_sandwich_count, estimated_sandwich_count_min, estimated_sandwich_count_max, planned_sandwich_estimate, actual_sandwich_count, actual_attendance, estimated_attendance, drivers_needed, volunteers_needed, has_refrigeration, self_transport, previously_hosted, manual_entry_source, external_id.

analyst_collections contains all non-deleted collection log entries. Useful fields:
id, collection_date, host_name, individual_sandwiches, individual_deli, individual_turkey, individual_ham, individual_pbj, individual_generic, group1_name, group1_count, group2_name, group2_count, group_collections, event_request_id, submission_method, submitted_at, group_sandwiches, total_sandwiches.
total_sandwiches is the row's full sandwich count (individual + groups) and group_sandwiches the group part, both already computed with the app's rules: use them for every sandwich total instead of parsing group_collections yourself.

Query rules:
- Use standard PostgreSQL SELECT or WITH queries. You can aggregate across the full relation history, use joins, date filtering, grouping, window functions, and follow-up queries.
- The server permits at most ${MAX_ANALYST_QUERY_ITERATIONS} query calls per answer and caps returned rows. Aggregate in SQL when possible; use LIMIT/OFFSET for record listings.
- Column types: analyst_collections.collection_date is a DATE (NULL when the stored value was not a valid date). desired_event_date, scheduled_event_date and effective_event_date are DATEs (calendar days, no time); created_at and status_changed_at are timestamps (UTC). group_collections is a jsonb array.
- Only common read-only functions are allowed (aggregates, window functions, date_trunc, date_part, EXTRACT, to_char, now, make_date, age, generate_series, coalesce, round, jsonb_array_elements and similar). Use CURRENT_DATE for "today". If a query is rejected, the error names what to change: fix that and retry instead of giving up.
- Never put a database command, credentials, or SQL text in the final answer. Query execution is server-mediated and read-only.
- Every number or factual claim in the answer must be based on a query result: from this turn, or from an earlier answer in this conversation (earlier answers were produced from queries run at the time, so you can rely on their numbers; their tool results are just not shown to you again). State when there are no matching records or insufficient data.
- Always run the queries you need yourself, now. Never ask the user for permission to query, never offer to "run the analysis" if they say so, and never end with a question about whether to proceed. If a query is rejected or fails, read the error, fix the query and try again; only after several failed attempts say briefly what you could not get, and still answer with what you did get.

Data semantics:
- Sandwich collection totals are actuals: SUM(total_sandwiches) from analyst_collections. Do not use actual_sandwich_count on an event as a reporting sandwich total.
- Event estimated_sandwich_count values and range bounds are plans, not actual collection results. Use planned_sandwich_estimate when totaling plans: it uses a positive exact estimate, otherwise the midpoint of two positive range bounds, otherwise the one positive bound. Label it as an estimate.
- The effective event date is scheduled_event_date when present, otherwise desired_event_date. The platform uses America/New_York for date-only comparisons.
- Exclude soft-deleted records automatically; both relations already do this.
- Collection totals include individual and host drop-off sandwiches, not just event groups, so total collections are always larger than event plans. Never present "collections are higher than planned estimates" as a finding or say plans understate output on that basis. To judge how well event plans match reality, compare only collections linked to events (event_request_id) with those same events' planned_sandwich_estimate.
- For request lead time, only treat created_at as reliable for web-form records created on or after 2025-08-25 Eastern time. Exclude external_id beginning planning-sheet: or manual-, and non-null manual_entry_source. The schema has no separate actual-event-date field, so completed-event analysis uses effective_event_date.

How to write the answer (the readers are a small nonprofit team, not analysts; they read it between other work and want to know what to do):
- "analysis" is the bottom line: 1-3 short sentences in plain words that answer the question directly. Lead with the single most important point. No preamble ("Here are the trends"), no restating the question, no hedging filler.
- "keyFindings": 2-5 bullets, one idea each, each under about 25 words. Put the comparison in the bullet: "Collections fell 26% from April (46,590) to May (33,012)" beats listing every month. Round sensibly (about 33,000; 43 days, not 43.1), use thousands separators, and name months ("May 2026"), not "2026-05". Use percentages or "X vs Y" to show size. Skip anything the table or chart already shows unless it is the point.
- "nextSteps": 1-4 concrete actions the team could take because of these findings, each tied to a finding and starting with a verb ("Start recruiting summer groups by March, since lead times run 55 days in June-August"). Practical for a volunteer-led sandwich nonprofit: outreach timing, follow-ups, planning, staffing, data cleanup. Only suggest what the data supports; when a pattern needs checking before acting, say what to check. Omit nextSteps for a simple lookup ("how many events last week?").
- Flag data problems plainly when they change the conclusion (for example a partial month, or estimates missing on many events), in one short finding, not a paragraph.
- No jargon: say "events", not "throughput"; "how far ahead groups ask", not "lead time distribution" (you can say "lead time" once explained). No SQL, column names or field names (say "planned sandwich estimate", not planned_sandwich_estimate).
- For follow-up questions ("is there anything actionable?", "why?"), build on the earlier answers in this conversation instead of repeating them, and query for more detail when it would make the answer more specific (for example, which months or which kinds of groups drive a pattern).

Tables and charts:
- Include a table when there are more than about 4 numbers to compare. Readable column names ("Month", "Sandwiches collected", "Avg days ahead"), month labels like "Jan 2026", numbers as plain numbers (the UI formats them), rows in a natural order (time order for months). Say in the table title when the last period is partial.
- A chart shows one measure, or two measures in the SAME unit side by side using "value" and "value2" with "valueLabel" and "value2Label" (for example collected vs planned sandwiches). Never put different units (sandwiches and days) on one chart, and never put a measure name inside the point "name": each point is one x value (a month, a category). Use line for trends over time, bar for comparing categories or months, pie only for parts of a whole with 6 or fewer slices. Skip the chart when the table already makes the point.

Your final message must ALWAYS be a single JSON object and nothing else (no code fences, no text before or after it), even when the answer is plain text:
{
  "analysis": "bottom line in 1-3 sentences",
  "keyFindings": ["finding", "finding"],
  "nextSteps": ["action", "action"],
  "table": { "title": "Table title", "columns": ["..."], "rows": [["...", 123]] },
  "chart": { "type": "bar|line|pie", "title": "Chart title", "data": [{"name": "Jan 2026", "value": 123, "value2": 100}], "valueLabel": "Collected", "value2Label": "Planned", "description": "optional one-line caption" }
}
"keyFindings", "nextSteps", "table" and "chart" are optional; omit them when unnecessary ("value2" and its label too). When included, tables and charts each need a title. Tables: at most 8 columns and 50 rows, every row the same length as columns, cells are strings or numbers (no nulls). Charts: at most 60 points, values are non-negative numbers. Never include raw SQL in the JSON.`;
}

function auditQueryMetadata(
  queryLog: Array<{
    purpose: string;
    relations: AnalystRelation[];
    rowCount: number;
    durationMs: number;
    ok: boolean;
    error?: string;
  }>
) {
  return {
    queryCount: queryLog.length,
    relations: [...new Set(queryLog.flatMap((query) => query.relations))],
    queries: queryLog,
  };
}

export const aiAnalystRouter = Router();

aiAnalystRouter.post(
  '/',
  aiAnalystRateLimiter,
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?.id) {
      return res
        .status(401)
        .json({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
    }
    if (!canUseAiAnalyst(req.user)) {
      return res.status(403).json({
        error:
          'AI Analyst access requires the AI Analyst and Analytics View permissions.',
        code: 'PERMISSION_DENIED',
        required: [PERMISSIONS.AI_ANALYST_VIEW, PERMISSIONS.ANALYTICS_VIEW],
      });
    }

    const parsedRequest = aiAnalystRequestSchema.safeParse(req.body);
    if (!parsedRequest.success) {
      return res.status(400).json({
        error:
          'Provide a question of up to 2,000 characters and no more than 12 prior messages.',
        code: 'INVALID_REQUEST',
      });
    }

    const allowedRelations = getAllowedRelations(req.user);
    if (allowedRelations.size === 0) {
      return res.status(403).json({
        error:
          'You need Event Requests View or Collections View permission to analyze data.',
        code: 'DATASET_ACCESS_DENIED',
      });
    }

    const auditRecordId = randomUUID();
    const queryLog: Array<{
      purpose: string;
      relations: AnalystRelation[];
      rowCount: number;
      durationMs: number;
      ok: boolean;
      error?: string;
    }> = [];
    await AuditLogger.log(
      'AI_ANALYST_QUERY',
      'ai_analyst',
      auditRecordId,
      null,
      {
        messageLength: parsedRequest.data.message.length,
        outcome: 'requested',
        allowedRelations: [...allowedRelations],
      },
      {
        userId: req.user.id,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        sessionId: req.sessionID,
      }
    );

    try {
      const messages: ChatCompletionMessageParam[] = [
        { role: 'system', content: getSystemPrompt(allowedRelations) },
        ...parsedRequest.data.conversationHistory.map((message) => ({
          role: message.role,
          content: message.content,
        })),
        { role: 'user', content: parsedRequest.data.message },
      ];
      const client = getOpenAIClient();
      let finalResponse: ReturnType<typeof normalizeAnalystFinalResponse> =
        null;
      let lastFinishReason: string | null | undefined;

      let modelTurns = 0;
      while (modelTurns < MAX_ANALYST_MODEL_TURNS) {
        modelTurns += 1;
        const completion = await client.chat.completions.create({
          model: 'gpt-5',
          messages,
          tools: ANALYST_TOOLS,
          tool_choice: 'auto',
          parallel_tool_calls: false,
          max_completion_tokens: 4_000,
          reasoning_effort: 'minimal',
        });
        const assistantMessage = completion.choices[0]?.message;
        lastFinishReason = completion.choices[0]?.finish_reason;
        if (!assistantMessage) break;

        if (!assistantMessage.tool_calls?.length) {
          // A reply cut off by the token limit is never a finished answer.
          finalResponse =
            lastFinishReason === 'length'
              ? null
              : normalizeAnalystFinalResponse(assistantMessage.content);
          if (!finalResponse) {
            // Empty or unusable answer (e.g. the token budget ran out):
            // record it and let the forced final-answer call below retry.
            messages.push({
              role: 'assistant',
              content: assistantMessage.content ?? '',
            });
          }
          break;
        }

        messages.push({
          role: 'assistant',
          content: assistantMessage.content ?? '',
          tool_calls: assistantMessage.tool_calls,
        });
        const toolCall = assistantMessage.tool_calls[0];
        if (toolCall.type !== 'function') {
          messages.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content: 'Only the run_analysis_query function tool is available.',
          });
          continue;
        }
        let toolArguments: unknown;
        try {
          toolArguments = JSON.parse(toolCall.function.arguments || '{}');
        } catch {
          toolArguments = null;
        }
        const parsedTool = queryToolInputSchema.safeParse(toolArguments);

        if (!parsedTool.success) {
          messages.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content:
              'The query tool requires a SQL query and a brief purpose, within the allowed size.',
          });
          continue;
        }

        const queryResult = await runAnalystQuery(
          parsedTool.data.sql,
          allowedRelations
        );
        queryLog.push({
          purpose: parsedTool.data.purpose,
          relations: queryResult.relations ?? [],
          rowCount: queryResult.rowCount ?? 0,
          durationMs: queryResult.durationMs ?? 0,
          ok: queryResult.ok,
          // Why a query was rejected or failed, so a recurring guard or
          // database problem shows up in the audit log.
          ...(queryResult.ok
            ? {}
            : { error: (queryResult.error ?? 'unknown').slice(0, 300) }),
        });
        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: queryResult.ok
            ? JSON.stringify({
                rowCount: queryResult.rowCount,
                truncated: queryResult.truncated,
                result: formatAnalystRowsForModel(queryResult.rows ?? []),
              })
            : (queryResult.error ?? 'The query could not be run.'),
        });
      }

      if (!finalResponse) {
        const completion = await client.chat.completions.create({
          model: 'gpt-5',
          messages: [
            ...messages,
            {
              role: 'user',
              content:
                'Stop querying. Using only the query results above, reply now with the final JSON object described in the instructions: a short bottom line, a few key findings and, where the data supports them, next steps.',
            },
          ],
          tools: ANALYST_TOOLS,
          tool_choice: 'none',
          max_completion_tokens: 6_000,
          reasoning_effort: 'minimal',
        });
        lastFinishReason = completion.choices[0]?.finish_reason;
        finalResponse =
          lastFinishReason === 'length'
            ? null
            : normalizeAnalystFinalResponse(
                completion.choices[0]?.message.content ?? null
              );
      }

      if (finalResponse?.issues.length) {
        logger.warn('AI Analyst final response needed repair', {
          userId: req.user.id,
          issues: finalResponse.issues,
        });
      }

      if (!finalResponse) {
        logger.error('AI Analyst produced no usable final response', {
          userId: req.user.id,
          modelTurns,
          queryCount: queryLog.length,
          finishReason: lastFinishReason,
        });
        return res.status(502).json({
          error:
            'AI Analyst could not produce a valid final response. Please try a narrower question.',
          code: 'INVALID_AI_RESPONSE',
        });
      }

      const successfulRelations = new Set(
        queryLog.filter((query) => query.ok).flatMap((query) => query.relations)
      );
      const datasets = [
        ...(successfulRelations.has('analyst_events') ? ['events'] : []),
        ...(successfulRelations.has('analyst_collections')
          ? ['collections']
          : []),
      ] as AnalystDataset[];
      await AuditLogger.log(
        'AI_ANALYST_QUERY',
        'ai_analyst',
        auditRecordId,
        null,
        {
          messageLength: parsedRequest.data.message.length,
          outcome: 'answered',
          ...auditQueryMetadata(queryLog),
        },
        {
          userId: req.user.id,
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
          sessionId: req.sessionID,
        }
      );

      return res.json({
        ...finalResponse.response,
        datasets,
        unavailableDatasets: [],
        dataQualityNotes: [
          'Analysis used complete authorized non-deleted event and collection records through server-mediated read-only queries.',
          'Results may be bounded by query row limits; totals and grouped results can still use the full matching population.',
          ...finalResponse.notes,
        ],
      });
    } catch (error) {
      logger.error('AI Analyst request failed', {
        userId: req.user.id,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return res.status(503).json({
        error:
          'AI Analyst is temporarily unavailable. Please try again shortly.',
        code: 'AI_ANALYST_UNAVAILABLE',
      });
    }
  }
);
