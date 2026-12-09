// Demo data: Yala National Park (Sri Lanka) and the collared animals.
// The boundary is a simplified outline for the demo, not an official survey boundary.

const PARK = {
  name: 'Yala National Park',
  center: [6.43, 81.50],
  zoom: 11,
  boundary: [
    [6.265, 81.380], [6.330, 81.315], [6.420, 81.300], [6.500, 81.330], [6.580, 81.400],
    [6.640, 81.500], [6.640, 81.620], [6.580, 81.700], [6.480, 81.720], [6.390, 81.680],
    [6.320, 81.600], [6.280, 81.500],
  ],
  // Places outside the park, used for human-wildlife conflict context.
  villages: [
    { name: 'Tissamaharama', lat: 6.280, lng: 81.287 },
    { name: 'Kirinda', lat: 6.215, lng: 81.330 },
    { name: 'Buttala', lat: 6.756, lng: 81.246 },
  ],
  stations: [
    { name: 'Palatupana Ranger Station', lat: 6.276, lng: 81.401 },
    { name: 'Katagamuwa Ranger Station', lat: 6.370, lng: 81.322 },
    { name: 'Gonagala Ranger Station', lat: 6.560, lng: 81.560 },
  ],
};

// COL-01 is the real Nexys A7 board; every other collar is simulated.
const ANIMALS = [
  { name: 'Raja',    species: 'Sri Lankan elephant',  sex: 'M', age: 38, status: 'Endangered', lat: 6.390, lng: 81.420, collared: '2026-11-02', notes: 'Adult tusker. Wears the live FPGA collar (Nexys A7). Known to approach Tissamaharama paddy fields in the dry season.' },
  { name: 'Kandula', species: 'Sri Lankan elephant',  sex: 'M', age: 24, status: 'Endangered', lat: 6.455, lng: 81.470, collared: '2026-09-14', notes: 'Young bull, often alone near Menik Ganga.' },
  { name: 'Menika',  species: 'Sri Lankan elephant',  sex: 'F', age: 31, status: 'Endangered', lat: 6.505, lng: 81.560, collared: '2026-08-21', notes: 'Matriarch of a herd of ~14.' },
  { name: 'Nilu',    species: 'Sri Lankan elephant',  sex: 'F', age: 19, status: 'Endangered', lat: 6.520, lng: 81.575, collared: '2026-08-21', notes: 'Member of Menika\'s herd.' },
  { name: 'Kotiya',  species: 'Sri Lankan leopard',   sex: 'M', age: 7,  status: 'Vulnerable', lat: 6.370, lng: 81.505, collared: '2026-10-05', notes: 'Dominant male of the Block I territory.' },
  { name: 'Natta',   species: 'Sri Lankan leopard',   sex: 'F', age: 5,  status: 'Vulnerable', lat: 6.345, lng: 81.470, collared: '2026-10-05', notes: 'Mother of two cubs (born 2026).' },
  { name: 'Sudu',    species: 'Sri Lankan leopard',   sex: 'F', age: 3,  status: 'Vulnerable', lat: 6.430, lng: 81.380, collared: '2026-11-12', notes: 'Pale coat, easy to identify on camera traps.' },
  { name: 'Tikiri',  species: 'Sri Lankan leopard',   sex: 'M', age: 4,  status: 'Vulnerable', lat: 6.590, lng: 81.620, collared: '2026-07-30', notes: 'Disputes territory with Kotiya.' },
  { name: 'Walasa',  species: 'Sri Lankan sloth bear', sex: 'M', age: 9, status: 'Vulnerable', lat: 6.410, lng: 81.560, collared: '2026-09-01', notes: 'Raids termite mounds near Patanangala.' },
  { name: 'Hiru',    species: 'Sri Lankan sloth bear', sex: 'F', age: 6, status: 'Vulnerable', lat: 6.480, lng: 81.400, collared: '2026-09-01', notes: 'Seen with one cub.' },
  { name: 'Kalu',    species: 'Sri Lankan sloth bear', sex: 'M', age: 11, status: 'Vulnerable', lat: 6.560, lng: 81.480, collared: '2026-06-18', notes: 'Old male, slow-moving.' },
  { name: 'Podi',    species: 'Sri Lankan elephant',  sex: 'M', age: 14, status: 'Endangered', lat: 6.330, lng: 81.360, collared: '2026-11-20', notes: 'Sub-adult, recently left his herd.' },
];

module.exports = { PARK, ANIMALS };
