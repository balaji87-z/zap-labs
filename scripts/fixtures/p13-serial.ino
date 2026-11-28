// ZapLabs blocks → Arduino C++ (generated — edit in the Code tab)
#include <Arduino.h>

void setup() {
  Serial.begin(9600);
}

void loop() {
  Serial.println("hello");
  Serial.println(analogRead(A0));
  analogWrite(9, 200);
  delay(200);
}
