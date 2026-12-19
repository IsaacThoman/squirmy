#include <stddef.h>
#include <sys/time.h>

static double gSquirmyBenchConstructorAt = 0;

__attribute__((constructor))
static void SquirmyBenchRecordConstructor(void) {
  if (gSquirmyBenchConstructorAt == 0) {
    struct timeval tv;
    if (gettimeofday(&tv, NULL) == 0) {
      gSquirmyBenchConstructorAt = (double)tv.tv_sec * 1000.0 + (double)tv.tv_usec / 1000.0;
    }
  }
}

double SquirmyBenchConstructorTimestampMs(void) {
  return gSquirmyBenchConstructorAt;
}
