import { Controller, Get } from '@nestjs/common';

@Controller()
export class HealthController {
  // A liveness probe only: PostgreSQL is checked once at start, not on every probe.
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
