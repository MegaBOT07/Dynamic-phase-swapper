#include <PZEM004Tv30.h>
#include <HardwareSerial.h>
#include <esp_now.h>
#include <WiFi.h>

// Receiver MAC
uint8_t broadcastAddress[] = {0x04, 0x83, 0x08, 0x57, 0x3C, 0x90};

// UARTs
HardwareSerial SerialPZEM1(0); // TX0/RX0
HardwareSerial SerialPZEM2(2); // TX2/RX2
HardwareSerial SerialPZEM3(1); // TX1/RX1

// PZEM objects
PZEM004Tv30 pzem1(SerialPZEM1, 3, 1);
PZEM004Tv30 pzem2(SerialPZEM2, 16, 17);
PZEM004Tv30 pzem3(SerialPZEM3, 19, 18);

// CSV buffer
char csvData[200];

esp_now_peer_info_t peerInfo;

// Callback (empty)
void OnDataSent(const wifi_tx_info_t *info, esp_now_send_status_t status) {}

void setup() {
  WiFi.mode(WIFI_STA);
  esp_now_init();
  esp_now_register_send_cb(OnDataSent);

  memcpy(peerInfo.peer_addr, broadcastAddress, 6);
  peerInfo.channel = 0;
  peerInfo.encrypt = false;
  esp_now_add_peer(&peerInfo);

  // Start UARTs
  SerialPZEM1.begin(9600, SERIAL_8N1, 3, 1);
  SerialPZEM2.begin(9600, SERIAL_8N1, 16, 17);
  SerialPZEM3.begin(9600, SERIAL_8N1, 19, 18);
}

// Function to read a meter with zero-check
void readMeter(PZEM004Tv30 &pzem, float &V, float &I, float &P, float &E, float &F, float &PF) {
  V = pzem.voltage();
  if (V <= 0.0 || isnan(V)) { // If no voltage, set all to 0
    V = I = P = E = F = PF = 0.0;
  } else {
    I = pzem.current();
    P = pzem.power();
    E = pzem.energy();
    F = pzem.frequency();
    PF = pzem.pf();
  }
}

void loop() {
  float v1,i1,p1,e1,f1,pf1;
  float v2,i2,p2,e2,f2,pf2;
  float v3,i3,p3,e3,f3,pf3;

  readMeter(pzem1, v1,i1,p1,e1,f1,pf1);
  readMeter(pzem2, v2,i2,p2,e2,f2,pf2);
  readMeter(pzem3, v3,i3,p3,e3,f3,pf3);

  // CSV: V,I,P,E,F,PF per meter
  snprintf(csvData, sizeof(csvData),
           "%.2f,%.2f,%.2f,%.2f,%.2f,%.2f,"
           "%.2f,%.2f,%.2f,%.2f,%.2f,%.2f,"
           "%.2f,%.2f,%.2f,%.2f,%.2f,%.2f",
           v1,i1,p1,e1,f1,pf1,
           v2,i2,p2,e2,f2,pf2,
           v3,i3,p3,e3,f3,pf3);

  esp_now_send(broadcastAddress, (uint8_t *)csvData, strlen(csvData) + 1);
  delay(2000);
}