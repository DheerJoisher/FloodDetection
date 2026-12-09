import { pool } from '@/lib/db';
import { errorResponse, withApiErrors } from '@/lib/api-errors';

export const runtime = 'nodejs';

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ stationId: string }> },
): Promise<Response> {
  return withApiErrors(async () => {
    const { stationId } = await context.params;
    const normalizedStationId = stationId.trim();
    if (!normalizedStationId || normalizedStationId.length > 50) {
      return errorResponse('station_id must be a non-empty string of at most 50 characters.', 400);
    }

    const url = new URL(request.url);
    const startDate = url.searchParams.get('start_date');
    const endDate = url.searchParams.get('end_date');
    const daysValue = url.searchParams.get('days');

    if (startDate && !isValidDate(startDate)) {
      return errorResponse('start_date must be a valid YYYY-MM-DD date.', 400);
    }
    if (endDate && !isValidDate(endDate)) {
      return errorResponse('end_date must be a valid YYYY-MM-DD date.', 400);
    }
    if (startDate && endDate && startDate > endDate) {
      return errorResponse('start_date must not be after end_date.', 400);
    }

    let days = 60;
    if (daysValue !== null) {
      if (!/^\d+$/.test(daysValue)) {
        return errorResponse('days must be an integer between 1 and 90.', 400);
      }
      days = Number(daysValue);
      if (!Number.isSafeInteger(days) || days < 1 || days > 90) {
        return errorResponse('days must be an integer between 1 and 90.', 400);
      }
    }

    const [metadataRows] = await pool.execute(
      `SELECT station_id, warning_level, danger_level, hfl
       FROM station_metadata
       WHERE station_id = ?
       LIMIT 1`,
      [normalizedStationId],
    );
    const metadata = (metadataRows as Array<Record<string, unknown>>)[0] ?? null;
    if (!metadata) {
      const [observationRows] = await pool.execute(
        'SELECT 1 FROM flood_data WHERE station_id = ? LIMIT 1',
        [normalizedStationId],
      );
      if ((observationRows as unknown[]).length === 0) {
        return errorResponse('Station was not found.', 404);
      }
    }

    let sql = `
      SELECT \`date\`, waterlevel, discharge, rain
      FROM flood_data
      WHERE station_id = ?`;
    const parameters: Array<string | number> = [normalizedStationId];
    if (startDate) {
      sql += ' AND `date` >= ?';
      parameters.push(startDate);
    }
    if (endDate) {
      sql += ' AND `date` <= ?';
      parameters.push(endDate);
    }
    sql += ' ORDER BY `date` ASC';
    sql += ' LIMIT ?';
    parameters.push(startDate || endDate ? 90 : days);

    const [rows] = await pool.execute(sql, parameters);
    let observations = (rows as Array<Record<string, unknown>>).map((row) => ({
      date: typeof row.date === 'string'
        ? row.date.slice(0, 10)
        : row.date instanceof Date
          ? row.date.toISOString().slice(0, 10)
          : null,
      water_level: typeof row.waterlevel === 'number' ? row.waterlevel : null,
      discharge: typeof row.discharge === 'number' ? row.discharge : null,
      rainfall: typeof row.rain === 'number' ? row.rain : null,
    })).filter((row) => row.date !== null);

    if (!startDate && !endDate) {
      const [latestRows] = await pool.execute(
        `SELECT \`date\`, waterlevel, discharge, rain
         FROM flood_data
         WHERE station_id = ?
         ORDER BY \`date\` DESC
         LIMIT ?`,
        [normalizedStationId, days],
      );
      observations = (latestRows as Array<Record<string, unknown>>)
        .map((row) => ({
          date: typeof row.date === 'string'
            ? row.date.slice(0, 10)
            : row.date instanceof Date
              ? row.date.toISOString().slice(0, 10)
              : null,
          water_level: typeof row.waterlevel === 'number' ? row.waterlevel : null,
          discharge: typeof row.discharge === 'number' ? row.discharge : null,
          rainfall: typeof row.rain === 'number' ? row.rain : null,
        }))
        .filter((row) => row.date !== null)
        .reverse();
    }

    return Response.json({
      station_id: normalizedStationId,
      window: {
        start_date: startDate,
        end_date: endDate,
        days,
      },
      thresholds: {
        warning_level: typeof metadata?.warning_level === 'number'
          ? metadata.warning_level
          : null,
        danger_level: typeof metadata?.danger_level === 'number'
          ? metadata.danger_level
          : null,
        hfl: typeof metadata?.hfl === 'number'
          ? metadata.hfl
          : null,
      },
      observations,
    }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  });
}
