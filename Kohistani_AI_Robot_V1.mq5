
#property copyright "Kohistani AI Trader"
#property version "1.10"
#property description "Multi Market Demo Signal Scanner"

input string Markets = "XAUUSD,EURUSD,GBPUSD,BTCUSD,ETHUSD";
input ENUM_TIMEFRAMES TimeFrame = PERIOD_M15;
input int FastEMA = 9;
input int SlowEMA = 21;
input int RSIPeriod = 14;
input int MaxHistory = 100;

string symbols[];
int fastHandles[];
int slowHandles[];
int rsiHandles[];
datetime lastBar[];
string signalHistory[];

int OnInit()
{
   if(FastEMA <= 0 || SlowEMA <= FastEMA || RSIPeriod <= 0)
      return INIT_PARAMETERS_INCORRECT;

   int total = StringSplit(Markets, ',', symbols);
   if(total <= 0)
      return INIT_FAILED;

   ArrayResize(fastHandles, total);
   ArrayResize(slowHandles, total);
   ArrayResize(rsiHandles, total);
   ArrayResize(lastBar, total);

   for(int i = 0; i < total; i++)
   {
      StringTrimLeft(symbols[i]);
      StringTrimRight(symbols[i]);

      fastHandles[i] = INVALID_HANDLE;
      slowHandles[i] = INVALID_HANDLE;
      rsiHandles[i] = INVALID_HANDLE;
      lastBar[i] = 0;

      if(!SymbolSelect(symbols[i], true))
      {
         Print("Unavailable symbol: ", symbols[i]);
         continue;
      }

      fastHandles[i] = iMA(symbols[i], TimeFrame,
                           FastEMA, 0, MODE_EMA, PRICE_CLOSE);

      slowHandles[i] = iMA(symbols[i], TimeFrame,
                           SlowEMA, 0, MODE_EMA, PRICE_CLOSE);

      rsiHandles[i] = iRSI(symbols[i], TimeFrame,
                           RSIPeriod, PRICE_CLOSE);

      if(fastHandles[i] == INVALID_HANDLE ||
         slowHandles[i] == INVALID_HANDLE ||
         rsiHandles[i] == INVALID_HANDLE)
      {
         Print("Indicator initialization failed: ", symbols[i]);
      }
   }

   EventSetTimer(30);
   Print("Kohistani AI Robot V1.1 Started");
   return INIT_SUCCEEDED;
}

void SaveSignal(string symbol, string signal, double rsi)
{
   string record = TimeToString(TimeCurrent()) + " | " +
                   symbol + " | " + signal +
                   " | RSI: " + DoubleToString(rsi, 2);

   Print(record);

   int count = ArraySize(signalHistory);

   if(count >= MaxHistory)
   {
      for(int i = 1; i < count; i++)
         signalHistory[i-1] = signalHistory[i];

      ArrayResize(signalHistory, count-1);
      count--;
   }

   ArrayResize(signalHistory, count+1);
   signalHistory[count] = record;
}

void OnTimer()
{
   for(int i = 0; i < ArraySize(symbols); i++)
   {
      if(fastHandles[i] == INVALID_HANDLE ||
         slowHandles[i] == INVALID_HANDLE ||
         rsiHandles[i] == INVALID_HANDLE)
         continue;

      datetime bar = iTime(symbols[i], TimeFrame, 1);

      if(bar == 0 || bar == lastBar[i])
         continue;

      double fastNow[1], fastPrev[1];
      double slowNow[1], slowPrev[1];
      double rsiNow[1];

      if(CopyBuffer(fastHandles[i], 0, 1, 1, fastNow) != 1)
         continue;

      if(CopyBuffer(fastHandles[i], 0, 2, 1, fastPrev) != 1)
         continue;

      if(CopyBuffer(slowHandles[i], 0, 1, 1, slowNow) != 1)
         continue;

      if(CopyBuffer(slowHandles[i], 0, 2, 1, slowPrev) != 1)
         continue;

      if(CopyBuffer(rsiHandles[i], 0, 1, 1, rsiNow) != 1)
         continue;

      lastBar[i] = bar;

      if(fastPrev[0] <= slowPrev[0] &&
         fastNow[0] > slowNow[0] &&
         rsiNow[0] > 50 && rsiNow[0] < 70)
      {
         SaveSignal(symbols[i], "BUY", rsiNow[0]);
      }
      else if(fastPrev[0] >= slowPrev[0] &&
              fastNow[0] < slowNow[0] &&
              rsiNow[0] < 50 && rsiNow[0] > 30)
      {
         SaveSignal(symbols[i], "SELL", rsiNow[0]);
      }
      else
      {
         SaveSignal(symbols[i], "HOLD", rsiNow[0]);
      }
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

      if(rsiHandles[i] != INVALID_HANDLE)
         IndicatorRelease(rsiHandles[i]);
   }

   Print("Kohistani AI Robot V1.1 Stopped");
}
