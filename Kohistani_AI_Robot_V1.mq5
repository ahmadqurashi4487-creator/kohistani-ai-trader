
#property copyright "Kohistani AI Trader"
#property version   "1.00"
#property description "Multi Market Demo Signal Scanner"

input string Markets = "XAUUSD,EURUSD,GBPUSD,BTCUSD,ETHUSD";
input ENUM_TIMEFRAMES TimeFrame = PERIOD_M15;
input int FastEMA = 9;
input int SlowEMA = 21;

string symbols[];
int fastHandles[];
int slowHandles[];
datetime lastBar[];

int OnInit()
{
   int total = StringSplit(Markets, ',', symbols);

   if(total <= 0) return INIT_FAILED;

   ArrayResize(fastHandles, total);
   ArrayResize(slowHandles, total);
   ArrayResize(lastBar, total);

   for(int i = 0; i < total; i++)
   {
      StringTrimLeft(symbols[i]);
      StringTrimRight(symbols[i]);

      if(!SymbolSelect(symbols[i], true))
      {
         Print("Symbol unavailable: ", symbols[i]);
         fastHandles[i] = INVALID_HANDLE;
         slowHandles[i] = INVALID_HANDLE;
         continue;
      }

      fastHandles[i] = iMA(symbols[i], TimeFrame,
                           FastEMA, 0, MODE_EMA, PRICE_CLOSE);

      slowHandles[i] = iMA(symbols[i], TimeFrame,
                           SlowEMA, 0, MODE_EMA, PRICE_CLOSE);

      lastBar[i] = 0;
   }

   EventSetTimer(30);
   Print("Kohistani AI Robot V1 Started");
   return INIT_SUCCEEDED;
}

void OnTimer()
{
   for(int i = 0; i < ArraySize(symbols); i++)
   {
      if(fastHandles[i] == INVALID_HANDLE ||
         slowHandles[i] == INVALID_HANDLE)
         continue;

      datetime bar = iTime(symbols[i], TimeFrame, 1);

      if(bar == 0 || bar == lastBar[i]) continue;

      double fastNow[1], fastPrev[1];
      double slowNow[1], slowPrev[1];

      if(CopyBuffer(fastHandles[i], 0, 1, 1, fastNow) != 1)
         continue;
      if(CopyBuffer(fastHandles[i], 0, 2, 1, fastPrev) != 1)
         continue;
      if(CopyBuffer(slowHandles[i], 0, 1, 1, slowNow) != 1)
         continue;
      if(CopyBuffer(slowHandles[i], 0, 2, 1, slowPrev) != 1)
         continue;

      lastBar[i] = bar;

      if(fastPrev[0] <= slowPrev[0] &&
         fastNow[0] > slowNow[0])
         Print(symbols[i], " | BUY SIGNAL");

      else if(fastPrev[0] >= slowPrev[0] &&
              fastNow[0] < slowNow[0])
         Print(symbols[i], " | SELL SIGNAL");

      else
         Print(symbols[i], " | HOLD");
   }
}

void OnDeinit(const int reason)
{
   EventKillTimer();

   for(int i = 0; i < ArraySize(symbols); i++)
   {
      if(fastHandles[i] != INVALID_HANDLE)
         IndicatorRelease(fastHandles[i]);

      if(slowHandles[i] != INVALID_HANDLE)
         IndicatorRelease(slowHandles[i]);
   }
}
