const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { generateRandomProfile, generateRandomUserAgent, detectInstalledChromeVersion } = require('./random');
const { inspectProxyLocation, inferCountryFromProxy } = require('./geo');
const { listProfiles, loadProfile } = require('./index');
const { numberNewProfile } = require('./profile-numbers');
const { startProfile, stopProfile, getSession, listSessions } = require('./manager');
const { connectOverCDP } = require('./cdp');
const { waitForLoggedInCookie, enableTwoFactorAndExport, extractFacebookCookiesAndUid, isCheckpointState, dismissSaveDeviceWithNotNow, dismissOnboardingNux } = require('./twofa-setup');
const { saveAccountLocally, removeAccountLocally, pushToLiveSheet, pushReportToLiveSheet, removeFromLiveSheet, saveCreatorReportEntry, loadCreatorReports, saveSheetUrl, loadSheetUrl, loadAutoDelete24h, claimUniqueUidForNumber, releaseClaimedUidIfOwner, LOCAL_JSON } = require('./sheet-sync');
const { forgetUidCheck } = require('./uid-checker');
const { pickAndPrepareProfilePic, uploadFacebookProfilePicture, restoreUnusedLocalPic } = require('./profile-pic');
const { createFacebookPageOnPage, generateRandomPageName } = require('./page-creator');
const { storageRoot } = require('./storage');
const { listMuMuDevices, arrangeMuMuWindows, launchScrcpyMirrors, runSingleMuMuAccount } = require('./mumu-creator');
const { runSingleFbLiteAccount, extractFbLiteCookiesInBackground } = require('./fb-lite-creator');

const FEMALE_FIRST_NAMES = [
  'Abigail', 'Ada', 'Adelaide', 'Adeline', 'Adriana', 'Adrienne', 'Agnes', 'Aileen',
  'Aimee', 'Alana', 'Alberta', 'Alejandra', 'Alexandra', 'Alexandria', 'Alexis', 'Alice',
  'Alicia', 'Alina', 'Alison', 'Allison', 'Alma', 'Alyssa', 'Amanda', 'Amelia',
  'Amelie', 'Amy', 'Ana', 'Anastasia', 'Andrea', 'Angela', 'Angelina', 'Anita',
  'Ann', 'Anna', 'Annabelle', 'Anne', 'Annette', 'Antonia', 'Ariana', 'Arianna',
  'Ariel', 'Arlene', 'Ashley', 'Astrid', 'Athena', 'Aubrey', 'Audrey', 'Aurora',
  'Ava', 'Avery', 'Barbara', 'Beatrice', 'Beatriz', 'Becky', 'Belinda', 'Bella',
  'Bernadette', 'Beth', 'Bethany', 'Betsy', 'Betty', 'Beverly', 'Bianca', 'Blair',
  'Blanca', 'Bonnie', 'Brenda', 'Brianna', 'Bridget', 'Brielle', 'Brittany', 'Brooke',
  'Brooklyn', 'Caitlin', 'Caitlyn', 'Camila', 'Camille', 'Candace', 'Candice', 'Cara',
  'Carla', 'Carly', 'Carmen', 'Carol', 'Carolina', 'Caroline', 'Carolyn', 'Carrie',
  'Casey', 'Cassandra', 'Catalina', 'Catherine', 'Cecilia', 'Celeste', 'Celia', 'Celine',
  'Charlene', 'Charlotte', 'Chelsea', 'Cheryl', 'Cheyenne', 'Chloe', 'Christina', 'Christine',
  'Cindy', 'Claire', 'Clara', 'Clarissa', 'Claudia', 'Colleen', 'Connie', 'Constance',
  'Cora', 'Courtney', 'Cristina', 'Cynthia', 'Dahlia', 'Dana', 'Daniela', 'Danielle',
  'Daphne', 'Darlene', 'Deborah', 'Debra', 'Delilah', 'Denise', 'Desiree', 'Diana',
  'Diane', 'Dolores', 'Dominique', 'Donna', 'Doreen', 'Doris', 'Dorothy', 'Edith',
  'Eileen', 'Elaine', 'Eleanor', 'Elena', 'Elisa', 'Elisabeth', 'Elise', 'Eliza',
  'Elizabeth', 'Ella', 'Ellen', 'Ellie', 'Eloise', 'Elsa', 'Emily', 'Emma',
  'Erica', 'Erika', 'Erin', 'Esmeralda', 'Estelle', 'Esther', 'Ethel', 'Eva',
  'Evelyn', 'Fatima', 'Felicia', 'Fernanda', 'Fiona', 'Florence', 'Frances', 'Francesca',
  'Freya', 'Gabriela', 'Gabrielle', 'Gail', 'Gemma', 'Genevieve', 'Georgia', 'Geraldine',
  'Gillian', 'Gina', 'Giselle', 'Gladys', 'Glenda', 'Gloria', 'Grace', 'Gracie',
  'Greta', 'Guadalupe', 'Gwen', 'Gwendolyn', 'Hailey', 'Hannah', 'Harper', 'Harriet',
  'Heather', 'Heidi', 'Helen', 'Helena', 'Hilary', 'Holly', 'Ida', 'Ilene',
  'Ingrid', 'Irene', 'Iris', 'Irma', 'Isabel', 'Isabella', 'Isabelle', 'Isla',
  'Jacqueline', 'Jamie', 'Jana', 'Jane', 'Janet', 'Janice', 'Janine', 'Jasmine',
  'Jean', 'Jeanette', 'Jeanne', 'Jenna', 'Jennifer', 'Jenny', 'Jessica', 'Jessie',
  'Jill', 'Jillian', 'Joan', 'Joanna', 'Joanne', 'Jocelyn', 'Jodi', 'Jodie',
  'Josephine', 'Joyce', 'Judith', 'Judy', 'Julia', 'Juliana', 'Julianna', 'Julie',
  'Juliet', 'Juliette', 'Kaitlyn', 'Karen', 'Karina', 'Karla', 'Kate', 'Katelyn',
  'Katharine', 'Katherine', 'Kathleen', 'Kathryn', 'Kathy', 'Katie', 'Katrina', 'Kayla',
  'Kaylee', 'Keira', 'Kelly', 'Kelsey', 'Kendall', 'Kendra', 'Kennedy', 'Kerry',
  'Kimberly', 'Kirsten', 'Kristen', 'Kristin', 'Kristina', 'Kylie', 'Lacey', 'Lara',
  'Larissa', 'Laura', 'Lauren', 'Laurie', 'Layla', 'Leah', 'Leanne', 'Lena',
  'Leslie', 'Leticia', 'Lia', 'Lillian', 'Lily', 'Linda', 'Lindsay', 'Lindsey',
  'Lisa', 'Lizbeth', 'Lois', 'Lola', 'Lora', 'Lorelei', 'Lorraine', 'Louise',
  'Lucia', 'Luciana', 'Lucille', 'Lucy', 'Luisa', 'Luna', 'Lydia', 'Lynda',
  'Lynn', 'Mackenzie', 'Madeleine', 'Madeline', 'Madelyn', 'Madison', 'Maeve', 'Magdalena',
  'Maggie', 'Marcia', 'Margaret', 'Margarita', 'Margot', 'Maria', 'Mariah', 'Mariana',
  'Marianne', 'Marie', 'Marilyn', 'Marina', 'Marion', 'Marisa', 'Marisol', 'Marissa',
  'Marjorie', 'Marlene', 'Marsha', 'Martha', 'Martina', 'Mary', 'Matilda', 'Maura',
  'Maureen', 'Maya', 'Megan', 'Meghan', 'Melanie', 'Melinda', 'Melissa', 'Mercedes',
  'Meredith', 'Mia', 'Michaela', 'Michele', 'Michelle', 'Mila', 'Mildred', 'Miranda',
  'Miriam', 'Molly', 'Monica', 'Monique', 'Morgan', 'Nadia', 'Nadine', 'Nancy',
  'Naomi', 'Natalia', 'Natalie', 'Natasha', 'Nicole', 'Nina', 'Noelle', 'Nora',
  'Norma', 'Olga', 'Olivia', 'Paige', 'Pamela', 'Paola', 'Patricia', 'Paula',
  'Pauline', 'Penelope', 'Penny', 'Peyton', 'Phoebe', 'Phyllis', 'Priscilla', 'Quinn',
  'Rachel', 'Raquel', 'Rebecca', 'Regina', 'Renee', 'Rhonda', 'Riley', 'Rita',
  'Roberta', 'Robin', 'Rochelle', 'Rosa', 'Rosalie', 'Rosalind', 'Rosemary', 'Roxanne',
  'Ruth', 'Rylee', 'Sabrina', 'Sadie', 'Sally', 'Samantha', 'Sandra', 'Sandy',
  'Sara', 'Sarah', 'Savannah', 'Scarlett', 'Selena', 'Serena', 'Shannon', 'Sharon',
  'Sheila', 'Shelby', 'Shelley', 'Sherry', 'Shirley', 'Sienna', 'Sierra', 'Silvia',
  'Simone', 'Sloane', 'Sofia', 'Sonia', 'Sonja', 'Sophia', 'Sophie', 'Stacey',
  'Stacy', 'Stella', 'Stephanie', 'Susan', 'Susanna', 'Suzanne', 'Sydney', 'Sylvia',
  'Tabitha', 'Tamara', 'Tammy', 'Tanya', 'Tara', 'Tatiana', 'Teresa', 'Tessa',
  'Theresa', 'Tiffany', 'Tina', 'Toni', 'Tonya', 'Tracy', 'Tricia', 'Valeria',
  'Valerie', 'Vanessa', 'Vera', 'Veronica', 'Vicki', 'Vicky', 'Victoria', 'Virginia',
  'Vivian', 'Wanda', 'Wendy', 'Whitney', 'Yolanda', 'Yvette', 'Yvonne', 'Zoe', 'Zoey'
].filter((v, i, a) => a.indexOf(v) === i);

const LAST_NAMES = [
  'Abbott', 'Acevedo', 'Acosta', 'Adams', 'Adkins', 'Aguilar', 'Aguirre', 'Albert',
  'Alexander', 'Alford', 'Allen', 'Allison', 'Alvarado', 'Alvarez', 'Andersen', 'Anderson',
  'Andrews', 'Anthony', 'Armstrong', 'Arnold', 'Ashley', 'Atkins', 'Atkinson', 'Austin',
  'Avery', 'Avila', 'Ayala', 'Ayers', 'Bailey', 'Baird', 'Baker', 'Baldwin',
  'Ball', 'Ballard', 'Banks', 'Barber', 'Barker', 'Barlow', 'Barnes', 'Barnett',
  'Barr', 'Barrera', 'Barrett', 'Barron', 'Barry', 'Bartlett', 'Barton', 'Bass',
  'Bates', 'Bauer', 'Baxter', 'Beasley', 'Beck',
  'Becker', 'Bell', 'Bender', 'Benjamin', 'Bennett', 'Benson', 'Bentley', 'Benton',
  'Berg', 'Berger', 'Bernard', 'Berry', 'Blackburn', 'Blackwell',
  'Blair', 'Blake', 'Blanchard', 'Blankenship', 'Blevins', 'Bolton', 'Bond', 'Bonner',
  'Booker', 'Boone', 'Booth', 'Bowen', 'Bowers', 'Bowman', 'Boyd', 'Boyer',
  'Boyle', 'Bradford', 'Bradley', 'Bradshaw', 'Brady', 'Bray', 'Brennan',
  'Brewer', 'Bridges', 'Briggs', 'Britt', 'Brock', 'Brooks', 'Brown',
  'Browning', 'Bruce', 'Bryan', 'Bryant', 'Buchanan', 'Buck', 'Buckley', 'Buckner',
  'Bullock', 'Burch', 'Burgess', 'Burke', 'Burks', 'Burnett', 'Burns', 'Burris',
  'Burt', 'Burton', 'Butler', 'Byers', 'Byrd', 'Cabrera', 'Cain',
  'Calderon', 'Caldwell', 'Calhoun', 'Callahan', 'Camacho', 'Cameron', 'Campbell', 'Campos',
  'Cannon', 'Cantrell', 'Cantu', 'Cardenas', 'Carey', 'Carlson', 'Carney', 'Carpenter',
  'Carr', 'Carrillo', 'Carroll', 'Carson', 'Carter', 'Carver', 'Case', 'Casey',
  'Castaneda', 'Castillo', 'Castro', 'Cervantes', 'Chambers', 'Chan', 'Chandler',
  'Chaney', 'Chang', 'Chapman', 'Charles', 'Chase', 'Chavez', 'Chen',
  'Christensen', 'Clark', 'Clarke', 'Clay', 'Clayton', 'Clements',
  'Clemons', 'Cleveland', 'Cline', 'Cobb', 'Cochran', 'Coffey', 'Cohen', 'Cole',
  'Coleman', 'Collier', 'Collins', 'Colon', 'Combs', 'Compton', 'Conley', 'Conner',
  'Conrad', 'Contreras', 'Conway', 'Cook', 'Cooke', 'Cooley', 'Cooper', 'Copeland',
  'Cortez', 'Cote', 'Cox', 'Craft', 'Craig', 'Crane', 'Crawford',
  'Crosby', 'Cross', 'Cruz', 'Cummings', 'Cunningham', 'Curry', 'Curtis', 'Dale',
  'Dalton', 'Daniel', 'Daniels', 'Daugherty', 'Davenport', 'David', 'Davidson', 'Davis',
  'Dawson', 'Decker', 'Dejesus', 'Delacruz', 'Delgado', 'Dennis', 'Diaz', 'Dickerson',
  'Dickson', 'Dillard', 'Dillon', 'Dixon', 'Dodson', 'Dominguez', 'Donaldson', 'Donovan',
  'Dorsey', 'Dotson', 'Douglas', 'Downs', 'Doyle', 'Drake', 'Dudley', 'Duffy',
  'Dunlap', 'Dunn', 'Duran', 'Durham', 'Dyer', 'Eaton', 'Edwards', 'Elliott',
  'Ellis', 'Ellison', 'Emerson', 'England', 'English', 'Erickson', 'Espinoza', 'Estes',
  'Estrada', 'Evans', 'Everett', 'Ewing', 'Farley', 'Farmer', 'Farrell', 'Faulkner',
  'Ferguson', 'Fernandez', 'Ferrell', 'Fields', 'Figueroa', 'Finch', 'Finley', 'Fischer',
  'Fitzgerald', 'Fitzpatrick', 'Fleming', 'Fletcher', 'Flores', 'Flowers', 'Floyd', 'Flynn',
  'Foley', 'Forbes', 'Ford', 'Foreman', 'Foster', 'Fowler', 'Francis', 'Franco',
  'Frank', 'Franklin', 'Franks', 'Frazier', 'Frederick', 'Freeman', 'French', 'Frost',
  'Fry', 'Frye', 'Fuentes', 'Fuller', 'Fulton', 'Gaines', 'Gallagher', 'Gallegos',
  'Galloway', 'Gamble', 'Garcia', 'Gardner', 'Garner', 'Garrett', 'Garrison', 'Garza',
  'Gates', 'Gentry', 'George', 'Gibbs', 'Gibson', 'Gilbert', 'Giles',
  'Gill', 'Gillespie', 'Gilliam', 'Gilmore', 'Glenn', 'Glover', 'Goff',
  'Golden', 'Gomez', 'Gonzales', 'Gonzalez', 'Goodman', 'Goodwin', 'Gordon',
  'Gould', 'Graham', 'Grant', 'Graves', 'Gray', 'Green', 'Greene', 'Greer',
  'Gregory', 'Griffin', 'Griffith', 'Grimes', 'Guerra', 'Guerrero', 'Guthrie',
  'Gutierrez', 'Guy', 'Guzman', 'Hahn', 'Hale', 'Haley', 'Hall', 'Hamilton',
  'Hammond', 'Hampton', 'Hancock', 'Haney', 'Hansen', 'Hanson', 'Hardin', 'Harding',
  'Hardy', 'Harmon', 'Harper', 'Harrell', 'Harrington', 'Harris', 'Harrison', 'Hart',
  'Hartman', 'Harvey', 'Hatfield', 'Hawkins', 'Hayden', 'Hayes', 'Haynes', 'Hays',
  'Heath', 'Hebert', 'Henderson', 'Hendricks', 'Hendrix', 'Henry', 'Hensley',
  'Henson', 'Herman', 'Hernandez', 'Herrera', 'Herring', 'Hess', 'Hester', 'Hewitt',
  'Hickman', 'Hicks', 'Higgins', 'Hill', 'Hines', 'Hinton', 'Hobbs', 'Hodge',
  'Hodges', 'Hoffman', 'Hogan', 'Holcomb', 'Holden', 'Holder', 'Holland', 'Holloway',
  'Holman', 'Holmes', 'Holt', 'Hood', 'Hooper', 'Hoover', 'Hopkins', 'Hopper',
  'Horn', 'Horne', 'Horton', 'Houston', 'Howard', 'Howe', 'Howell',
  'Hubbard', 'Huber', 'Hudson', 'Huff', 'Huffman', 'Hughes', 'Hull', 'Humphrey',
  'Hunt', 'Hurley', 'Hurst', 'Hutchinson', 'Hyde', 'Ingram', 'Irwin', 'Jackson',
  'Jacobs', 'Jacobson', 'James', 'Jarvis', 'Jefferson', 'Jenkins', 'Jennings', 'Jensen',
  'Jimenez', 'Johns', 'Johnson', 'Johnston', 'Jones', 'Jordan', 'Joseph', 'Joyce',
  'Joyner', 'Juarez', 'Kane', 'Kaufman', 'Keith', 'Keller', 'Kelley',
  'Kelly', 'Kemp', 'Kennedy', 'Kent', 'Kerr', 'Kidd', 'Kim',
  'Kirby', 'Kirk', 'Kirkland', 'Klein', 'Kline', 'Knapp', 'Knox', 'Koch',
  'Kramer', 'Lamb', 'Lambert', 'Lancaster', 'Landry', 'Lane', 'Lang', 'Langley',
  'Lara', 'Larsen', 'Larson', 'Lawrence', 'Lawson', 'Le', 'Leach', 'Leblanc',
  'Lee', 'Leon', 'Leonard', 'Lester', 'Levine', 'Levy', 'Lewis', 'Lindsay',
  'Lindsey', 'Livingston', 'Lloyd', 'Logan', 'Long', 'Lopez', 'Lott',
  'Lowe', 'Lowery', 'Lucas', 'Luna', 'Lynch', 'Lynn', 'Lyons',
  'Macdonald', 'Macias', 'Mack', 'Madden', 'Maddox', 'Maldonado', 'Malone', 'Mann',
  'Manning', 'Marks', 'Marquez', 'Marsh', 'Marshall', 'Martin', 'Martinez', 'Massey',
  'Mathews', 'Mathis', 'Matthews', 'Maxwell', 'May', 'Mayer', 'Maynard', 'Mayo',
  'Mays', 'Mcbride', 'Mccall', 'Mccarthy', 'Mccarty', 'Mcclain', 'Mcclure', 'Mcconnell',
  'Mccormick', 'Mccoy', 'Mccray', 'Mccullough', 'Mcdaniel', 'Mcdonald', 'Mcdowell', 'Mcfadden',
  'Mcfarland', 'Mcgee', 'Mcgowan', 'Mcguire', 'Mcintosh', 'Mcintyre', 'Mckay', 'Mckee',
  'Mckenzie', 'Mckinney', 'Mclaughlin', 'Mclean', 'Mcleod', 'Mcmahon', 'Mcmillan', 'Mcneil',
  'Mcpherson', 'Meadows', 'Medina', 'Mejia', 'Melendez', 'Melton', 'Mendez', 'Mendoza',
  'Mercado', 'Mercer', 'Merrill', 'Merritt', 'Meyer', 'Meyers', 'Michael', 'Middleton',
  'Miles', 'Miller', 'Mills', 'Miranda', 'Mitchell', 'Molina', 'Monroe', 'Montgomery',
  'Montoya', 'Moody', 'Moore', 'Morales', 'Moran', 'Moreno', 'Morgan', 'Morin',
  'Morris', 'Morrison', 'Morrow', 'Morse', 'Morton', 'Moses', 'Mosley', 'Moss',
  'Mueller', 'Mullen', 'Mullins', 'Munoz', 'Murphy', 'Murray', 'Myers', 'Nash',
  'Navarro', 'Neal', 'Nelson', 'Newman', 'Newton', 'Nguyen', 'Nichols', 'Nicholson',
  'Nielsen', 'Nieves', 'Nixon', 'Nolan', 'Norman', 'Norris', 'Norton', 'Nunez',
  'Obrien', 'Ochoa', 'Oconnell', 'Oconnor', 'Odom', 'Odonnell', 'Oliver', 'Olsen',
  'Olson', 'Oneal', 'Oneil', 'Oneill', 'Orr', 'Ortega', 'Ortiz', 'Osborn',
  'Osborne', 'Owen', 'Owens', 'Pace', 'Pacheco', 'Padilla', 'Palmer', 'Park',
  'Parker', 'Parks', 'Parrish', 'Parsons', 'Patel', 'Patrick', 'Patterson', 'Patton',
  'Paul', 'Payne', 'Pearson', 'Peck', 'Pena', 'Pennington', 'Perez', 'Perkins',
  'Perry', 'Peters', 'Petersen', 'Peterson', 'Phelps', 'Phillips', 'Pickett',
  'Pierce', 'Pittman', 'Pitts', 'Pollard', 'Poole', 'Porter', 'Potter', 'Potts',
  'Powell', 'Powers', 'Pratt', 'Preston', 'Price', 'Pruitt', 'Puckett', 'Pugh',
  'Quinn', 'Ramirez', 'Ramos', 'Ramsey', 'Randall', 'Randolph', 'Rasmussen', 'Ratliff',
  'Ray', 'Raymond', 'Reed', 'Reese', 'Reeves', 'Reid', 'Reilly', 'Reyes',
  'Reynolds', 'Rhodes', 'Rice', 'Richard', 'Richards', 'Richardson', 'Richmond',
  'Riddle', 'Riggs', 'Riley', 'Rios', 'Rivas', 'Rivera', 'Rivers', 'Roach',
  'Robbins', 'Roberson', 'Roberts', 'Robertson', 'Robinson', 'Robles', 'Rocha', 'Rodgers',
  'Rodriguez', 'Rodriquez', 'Rogers', 'Rojas', 'Rollins', 'Roman', 'Romero', 'Rosa',
  'Rosales', 'Rosario', 'Ross', 'Roth', 'Rowe', 'Rowland', 'Roy', 'Ruiz',
  'Rush', 'Russell', 'Russo', 'Rutledge', 'Ryan', 'Salas', 'Salazar', 'Salinas',
  'Sampson', 'Sanchez', 'Sanders', 'Sandoval', 'Sanford', 'Santana', 'Santiago', 'Santos',
  'Saunders', 'Sawyer', 'Schmidt', 'Schneider', 'Schroeder', 'Schultz', 'Schwartz',
  'Scott', 'Sears', 'Sellers', 'Serrano', 'Sexton', 'Shaffer', 'Shannon', 'Sharp',
  'Shaw', 'Shelton', 'Shepard', 'Shepherd', 'Sheppard', 'Sherman', 'Shields',
  'Silva', 'Simmons', 'Simon', 'Simpson', 'Sims', 'Singh', 'Singleton', 'Skinner',
  'Slater', 'Sloan', 'Smith', 'Snider', 'Snyder', 'Solis', 'Solomon',
  'Sosa', 'Soto', 'Sparks', 'Spears', 'Spence', 'Spencer', 'Stafford', 'Stanley',
  'Stanton', 'Stark', 'Steele', 'Stein', 'Stephens', 'Stephenson', 'Stevens', 'Stevenson',
  'Stewart', 'Stokes', 'Strickland', 'Stuart', 'Suarez', 'Sullivan',
  'Summers', 'Sutton', 'Swanson', 'Sweeney', 'Sykes', 'Talley', 'Tanner', 'Tate',
  'Taylor', 'Terrell', 'Terry', 'Thomas', 'Thompson', 'Thornton', 'Tillman', 'Todd',
  'Torres', 'Townsend', 'Tran', 'Travis', 'Trevino', 'Trujillo', 'Tucker', 'Turner',
  'Tyler', 'Tyson', 'Underwood', 'Valdez', 'Valencia', 'Valentine', 'Valenzuela', 'Vance',
  'Vargas', 'Vasquez', 'Vaughan', 'Vaughn', 'Vazquez', 'Vega', 'Velasquez', 'Velazquez',
  'Velez', 'Villa', 'Villanueva', 'Villarreal', 'Villegas', 'Vincent', 'Vinson', 'Wade',
  'Wagner', 'Walker', 'Wall', 'Wallace', 'Waller', 'Walls', 'Walsh', 'Walter',
  'Walters', 'Walton', 'Wang', 'Ward', 'Ware', 'Warner', 'Warren', 'Washington',
  'Waters', 'Watkins', 'Watson', 'Watts', 'Weaver', 'Webb', 'Weber', 'Webster',
  'Weeks', 'Weiss', 'Welch', 'Wells', 'West', 'Wheeler', 'Whitaker', 'White',
  'Whitehead', 'Whitfield', 'Whitley', 'Whitney', 'Wiggins', 'Wilcox', 'Wilder', 'Wiley',
  'Wilkerson', 'Wilkins', 'Wilkinson', 'William', 'Williams', 'Williamson', 'Willis', 'Wilson',
  'Winters', 'Witt', 'Wolfe', 'Wong', 'Woodard', 'Woodruff', 'Woodward',
  'Workman', 'Wright', 'Wyatt', 'Wynn', 'Yang', 'Yates', 'York', 'Young',
  'Zamora', 'Zavala', 'Zhang', 'Zimmerman', 'Zuniga'
].filter((v, i, a) => a.indexOf(v) === i);

const USED_NAMES_FILE = path.join(storageRoot, 'data', 'used-names.json');
let usedNamesLoaded = false;
const recentFirstNames = [];
const recentLastNames = [];
const recentFullNames = new Set();

function loadUsedNamesHistory() {
  if (usedNamesLoaded) return;
  usedNamesLoaded = true;
  try {
    if (!fs.existsSync(USED_NAMES_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(USED_NAMES_FILE, 'utf8'));
    if (Array.isArray(raw?.first)) recentFirstNames.push(...raw.first.slice(-340));
    if (Array.isArray(raw?.last)) recentLastNames.push(...raw.last.slice(-550));
    if (Array.isArray(raw?.full)) raw.full.slice(-2000).forEach(n => recentFullNames.add(n));
  } catch {}
}

function saveUsedNamesHistory() {
  try {
    fs.mkdirSync(path.dirname(USED_NAMES_FILE), { recursive: true });
    fs.writeFileSync(USED_NAMES_FILE, JSON.stringify({
      first: recentFirstNames.slice(-340),
      last: recentLastNames.slice(-550),
      full: Array.from(recentFullNames).slice(-2000)
    }));
  } catch {}
}

function pickNonRepeatingFromPool(pool, recentList, windowSize) {
  const recentSet = new Set(recentList);
  let candidates = pool.filter(n => !recentSet.has(n));
  if (!candidates.length) {
    recentList.length = 0;
    candidates = pool;
  }
  const picked = candidates[crypto.randomInt(0, candidates.length)];
  recentList.push(picked);
  if (recentList.length > windowSize) recentList.shift();
  return picked;
}

const fbCreatorJobs = new Map();
const activeCreatorProfiles = new Set();

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];
const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

const MALE_FIRST_NAMES = [
  'Aaron', 'Adam', 'Adrian', 'Alan', 'Albert', 'Alex', 'Alexander', 'Alfred', 'Andrew', 'Anthony',
  'Arthur', 'Austin', 'Barry', 'Benjamin', 'Bernard', 'Blake', 'Bradley', 'Brandon', 'Brent', 'Brett',
  'Brian', 'Bruce', 'Bryan', 'Caleb', 'Calvin', 'Cameron', 'Carl', 'Carlos', 'Carter', 'Charles',
  'Chase', 'Christian', 'Christopher', 'clarence', 'Clark', 'Clayton', 'Clifford', 'clinton', 'Cody', 'Cole',
  'Colin', 'Connor', 'Corey', 'Craig', 'Curtis', 'Dale', 'Damian', 'Daniel', 'Darren', 'David',
  'Dean', 'Dennis', 'Derek', 'Devin', 'Dominic', 'Donald', 'Douglas', 'Drew', 'Dustin', 'Dylan',
  'Earl', 'Eddie', 'Edgar', 'Edward', 'Edwin', 'Eli', 'Elijah', 'Elliott', 'Eric', 'Erik',
  'Ernest', 'Ethan', 'Eugene', 'Evan', 'Felix', 'Fernando', 'Floyd', 'Francis', 'Frank', 'Franklin',
  'Frederick', 'Gabriel', 'Garrett', 'Gary', 'Gavin', 'George', 'Gerald', 'Gilbert', 'Glenn', 'Gordon',
  'Graham', 'Grant', 'Gregory', 'Harold', 'Harrison', 'Harry', 'Harvey', 'Hector', 'Henry', 'Herbert',
  'Howard', 'Hudson', 'Hugh', 'Hunter', 'Ian', 'Isaac', 'Isaiah', 'Ivan', 'Jack', 'Jackson',
  'Jacob', 'James', 'Jared', 'Jason', 'Jasper', 'Javier', 'Jay', 'Jeffrey', 'Jeremy', 'Jerome',
  'Jerry', 'Jesse', 'Joel', 'John', 'Jonathan', 'Jordan', 'Jorge', 'Jose', 'Joseph', 'Joshua',
  'Julian', 'Justin', 'Keith', 'Kenneth', 'Kevin', 'Kyle', 'Lance', 'Larry', 'Lawrence', 'Leo',
  'Leonard', 'Levi', 'Liam', 'Lloyd', 'Logan', 'Louis', 'Lucas', 'Luke', 'Malcolm', 'Marcus',
  'Mark', 'Marshall', 'Martin', 'Mason', 'Matthew', 'Maurice', 'Max', 'Maxwell', 'Michael', 'Miles',
  'Mitchell', 'Nathan', 'Nathaniel', 'Neil', 'Nelson', 'Nicholas', 'Noah', 'Nolan', 'Norman', 'Oliver',
  'Omar', 'Oscar', 'Owen', 'Patrick', 'Paul', 'Peter', 'Philip', 'Phillip', 'Preston', 'Rafael',
  'Ralph', 'Randall', 'Randy', 'Raymond', 'Ricardo', 'Richard', 'Riley', 'Robert', 'Rodney', 'Roger',
  'Ronald', 'Ross', 'Roy', 'Russell', 'Ryan', 'Samuel', 'Scott', 'Sean', 'Sebastian', 'Seth',
  'Shane', 'Shawn', 'Simon', 'Spencer', 'Stanley', 'Stephen', 'Steven', 'Stuart', 'Taylor', 'Terrance',
  'Theodore', 'Thomas', 'Timothy', 'Todd', 'Tony', 'Travis', 'Trevor', 'Troy', 'Tyler', 'Victor',
  'Vincent', 'Wade', 'Wallace', 'Walter', 'Warren', 'Wayne', 'Wesley', 'William', 'Wyatt', 'Zachary'
].map(n => n.charAt(0).toUpperCase() + n.slice(1));

function generateRandomPassword() {
  const stems = [
    'Melo', 'Tara', 'Vira', 'Nola', 'Kira', 'Sora', 'Luma', 'Zara', 'Dina', 'Rhea',
    'Bryn', 'Cora', 'Juno', 'Vera', 'Nora', 'Cleo', 'Maya', 'Faye', 'Rosa', 'Talia',
    'Alva', 'Elma', 'Orla', 'Sena', 'Kaya', 'Lina', 'Pria', 'Yara', 'Zora', 'Rina'
  ];
  const symbols = ['@', '#'];
  const tail = 'abcdefghjkmnpqrstuvwxyz';
  const stem = stems[crypto.randomInt(0, stems.length)];
  const sym = symbols[crypto.randomInt(0, symbols.length)];
  const num = crypto.randomInt(1000, 9999);
  const c1 = tail[crypto.randomInt(0, tail.length)];
  const c2 = tail[crypto.randomInt(0, tail.length)];
  return `${stem}${sym}${num}${c1}${c2}`;
}

const DUP_UID_FALLBACK_PASSWORD = 'Sumaiya@88';

function resolveDuplicateUidFallbackPassword(previousPassword = '', fallbackPassword = DUP_UID_FALLBACK_PASSWORD) {
  const prev = String(previousPassword || '').trim();
  const target = String(fallbackPassword || DUP_UID_FALLBACK_PASSWORD).trim() || DUP_UID_FALLBACK_PASSWORD;
  return prev === target ? generateRandomPassword() : target;
}

function generateRandomBirthday(options = {}) {
  const rawMin = Number(options?.minYear);
  const rawMax = Number(options?.maxYear);
  const minYear = Number.isFinite(rawMin) ? Math.floor(rawMin) : 1997;
  const maxYear = Number.isFinite(rawMax) && rawMax >= minYear ? Math.floor(rawMax) : Math.max(minYear, 2002);
  const monthIdx = Math.floor(Math.random() * 12); // 0..11
  const monthNum = monthIdx + 1;
  const day = 1 + Math.floor(Math.random() * 28); // 1..28
  const year = minYear + Math.floor(Math.random() * (maxYear - minYear + 1));
  return {
    monthNum,
    monthName: MONTH_NAMES[monthIdx],
    monthAbbr: MONTH_ABBR[monthIdx],
    day,
    year,
    display: `${MONTH_NAMES[monthIdx]} ${day}, ${year}`
  };
}

function generateRandomPersonName(gender = 'female') {
  const isMale = String(gender || '').toLowerCase() === 'male';
  const firstPool = isMale ? MALE_FIRST_NAMES : FEMALE_FIRST_NAMES;
  loadUsedNamesHistory();
  const firstWindow = Math.max(10, Math.floor(firstPool.length * 0.85));
  const lastWindow = Math.max(10, Math.floor(LAST_NAMES.length * 0.85));
  let firstName = '';
  let lastName = '';
  let fullName = '';

  for (let attempt = 0; attempt < 12; attempt++) {
    firstName = pickNonRepeatingFromPool(firstPool, recentFirstNames, firstWindow);
    lastName = pickNonRepeatingFromPool(LAST_NAMES, recentLastNames, lastWindow);
    fullName = `${firstName} ${lastName}`;
    if (!recentFullNames.has(fullName)) break;
  }

  if (recentFullNames.size >= 2000) {
    const kept = Array.from(recentFullNames).slice(-1000);
    recentFullNames.clear();
    kept.forEach(n => recentFullNames.add(n));
  }
  recentFullNames.add(fullName);
  saveUsedNamesHistory();
  return { firstName, lastName, fullName };
}

function generateRandomFemaleName() {
  return generateRandomPersonName('female');
}

function generateRandomMaleName() {
  return generateRandomPersonName('male');
}

function resolveTargetGender(genderMode = 'auto', defaultAutoGender = 'female') {
  const mode = String(genderMode || 'auto').toLowerCase();
  if (mode === 'male') return 'male';
  if (mode === 'female') return 'female';
  if (mode === 'random') return Math.random() < 0.5 ? 'male' : 'female';
  if (defaultAutoGender === 'random') return Math.random() < 0.5 ? 'male' : 'female';
  return String(defaultAutoGender || '').toLowerCase() === 'male' ? 'male' : 'female';
}

function cleanCustomNameLine(rawName) {
  let s = String(rawName || '').replace(/[\t\u00A0\u3000]+|\s+/g, ' ').trim();
  if (!s) return '';
  s = s.replace(/^\s*(?:[#•*\-–—]+|\[\s*\d+\s*\]|\(?\s*\d+\s*(?:\\?\.|[)\]:\-–—])+)\s*/u, '');
  s = s.replace(/[\s\\,;:"'`]+$/gu, '').replace(/\.+$/g, '').trim();
  s = s.replace(/^[\s\\,;:"'`]+/u, '').trim();
  // Support names in every Unicode script/language worldwide
  if (!s || !/\p{L}/u.test(s)) return '';
  return s;
}

function splitFullNameParts(rawName, fallbackGender = 'female') {
  const cleaned = cleanCustomNameLine(rawName);
  if (!cleaned) return null;
  const parts = cleaned.split(' ');
  const firstName = parts[0];
  let lastName = parts.slice(1).join(' ').trim();
  if (!lastName) {
    lastName = generateRandomPersonName(fallbackGender).lastName;
  }
  return { firstName, lastName, fullName: `${firstName} ${lastName}` };
}

function resolveCreatorNameAndGender({
  itemIndex = 1,
  payload = {},
  limitedMode = false,
  defaultAutoGender = null,
  prevName = '',
  retryAttempt = 0
} = {}) {
  const fallbackAuto = defaultAutoGender || (limitedMode ? 'male' : 'female');
  const gender = resolveTargetGender(payload?.genderMode, fallbackAuto);
  const customNames = Array.isArray(payload?.customNames)
    ? payload.customNames.map(cleanCustomNameLine).filter(Boolean)
    : [];
  const repeatCustomNames = payload?.repeatCustomNames !== false;
  const idx0 = Math.max(0, (Number(itemIndex) || 1) - 1);

  let chosenName = null;
  let usedCustomName = false;

  if (customNames.length > 0) {
    let pickIdx = -1;
    const effectiveIdx = idx0 + Math.max(0, Number(retryAttempt) || 0);
    if (repeatCustomNames) {
      pickIdx = effectiveIdx % customNames.length;
    } else if (idx0 < customNames.length) {
      pickIdx = effectiveIdx < customNames.length ? effectiveIdx : idx0;
    }
    if (pickIdx >= 0 && customNames[pickIdx]) {
      chosenName = splitFullNameParts(customNames[pickIdx], gender);
      usedCustomName = !!chosenName;
    }
  }

  if (!chosenName) {
    let generated = generateRandomPersonName(gender);
    for (let nTry = 0; nTry < 4 && prevName && generated.fullName === prevName; nTry++) {
      generated = generateRandomPersonName(gender);
    }
    chosenName = generated;
  }

  const customFirst = String(payload?.customFirstName || '').trim();
  const customLast = String(payload?.customLastName || '').trim();
  const firstName = customFirst || chosenName.firstName;
  const lastName = customLast || chosenName.lastName;
  const fullName = `${firstName} ${lastName}`;

  return {
    gender,
    genderLabel: gender === 'male' ? 'Male' : 'Female',
    firstName,
    lastName,
    fullName,
    usedCustomName
  };
}

/**
 * Parses proxy strings in formats:
 * - host:port:username:password
 * - host:port
 * - scheme://host:port:username:password
 * - scheme://username:password@host:port
 * - username:password@host:port
 */
function parseProxyInput(rawInput, defaultScheme = 'http') {
  const raw = String(rawInput || '').trim();
  if (!raw) return null;

  const allowedSchemes = ['http', 'https', 'socks5'];
  let scheme = allowedSchemes.includes(defaultScheme) ? defaultScheme : 'http';
  let body = raw;

  const schemeMatch = /^([a-zA-Z0-9]+):\/\/(.+)$/.exec(raw);
  if (schemeMatch) {
    const foundScheme = schemeMatch[1].toLowerCase();
    if (allowedSchemes.includes(foundScheme)) scheme = foundScheme;
    body = schemeMatch[2].trim();
  }

  // Handle user:pass@host:port
  if (body.includes('@')) {
    const atIdx = body.lastIndexOf('@');
    const authPart = body.slice(0, atIdx);
    const hostPart = body.slice(atIdx + 1);
    const hostColon = hostPart.lastIndexOf(':');
    if (hostColon === -1) throw new Error('Invalid proxy format: missing port after host');
    const host = hostPart.slice(0, hostColon).trim();
    const port = Number(hostPart.slice(hostColon + 1).trim());
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Invalid proxy host or port');
    }
    const authColon = authPart.indexOf(':');
    const username = authColon === -1 ? authPart : authPart.slice(0, authColon);
    const password = authColon === -1 ? '' : authPart.slice(authColon + 1);
    return { scheme, host, port, username: username || undefined, password: password || undefined };
  }

  // Handle host:port or host:port:username:password
  const parts = body.split(':');
  if (parts.length < 2) {
    throw new Error('Proxy must be in host:port or host:port:username:password format');
  }

  const host = parts[0].trim();
  const port = Number(parts[1].trim());
  if (!host || /[\s/@\\?#]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid proxy host or port (1-65535)');
  }

  const username = parts.length >= 3 ? parts[2].trim() : '';
  const password = parts.length >= 4 ? parts.slice(3).join(':').trim() : '';

  return {
    scheme,
    host,
    port,
    username: username || undefined,
    password: password || undefined
  };
}

function parseProxyList(rawInput, defaultScheme = 'http') {
  const lines = String(rawInput || '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(s => s && !s.startsWith('#'));
  if (!lines.length) return [];
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      const parsed = parseProxyInput(lines[i], defaultScheme);
      if (parsed) {
        parsed.raw = lines[i];
        out.push(parsed);
      }
    } catch (err) {
      throw new Error(`Proxy Line ${i + 1}: ${err.message}`);
    }
  }
  return out;
}

async function buildProxyPoolWithSticky(proxyList, autoSticky = true, logFn = () => {}) {
  const list = Array.isArray(proxyList) ? proxyList : [];
  if (!list.length) {
    return { pool: [], parsedProxy: null, stickySessionsEnabled: false };
  }
  const probeCache = new Map();
  for (const p of list) {
    if (autoSticky !== false && supportsStickySessionTag(p.username)) {
      const hostKey = `${p.scheme}://${p.host}:${p.port}`;
      if (!probeCache.has(hostKey)) {
        const probe = await probeStickyProxySupport(p, logFn);
        probeCache.set(hostKey, !!probe.enabled);
      }
      p._stickyEnabled = probeCache.get(hostKey);
    } else {
      p._stickyEnabled = false;
    }
  }
  return {
    pool: list,
    parsedProxy: list[0],
    stickySessionsEnabled: !!list[0]._stickyEnabled
  };
}

function supportsStickySessionTag(username) {
  if (!username) return false;
  return /-(?:session|sessid|sesstime|country|geo|region|state|city|asn|isp|rotate|rotating)\b/i.test(String(username));
}

function applyProxyStickySession(proxy, sessionToken) {
  if (!proxy || !proxy.username || !supportsStickySessionTag(proxy.username)) {
    return proxy;
  }
  const token = String(sessionToken || crypto.randomBytes(4).toString('hex')).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
  if (!token) return proxy;

  const isProxiesFood = /proxiesfood/i.test(String(proxy.host || ''));
  let nextUser = String(proxy.username);
  if (isProxiesFood) {
    // ProxiesFood expects lowercase country codes (e.g. -country-us)
    nextUser = nextUser.replace(/-(country|geo|region|state|city)-([A-Za-z0-9]+)/gi, (_, k, v) => `-${k.toLowerCase()}-${v.toLowerCase()}`);
  }
  if (/([_-])(session|sessid)[_-][a-zA-Z0-9]+/i.test(nextUser)) {
    nextUser = nextUser.replace(/([_-])(session|sessid)[_-][a-zA-Z0-9]+/ig, `$1$2-${token}`);
  } else {
    nextUser = nextUser.replace(/-(?:rotate|rotating)\b/ig, '');
    nextUser = `${nextUser}-session-${token}`;
  }
  if (isProxiesFood && !/-time-[a-zA-Z0-9]+/i.test(nextUser)) {
    nextUser = `${nextUser}-time-10m`;
  }
  return { ...proxy, username: nextUser };
}

function formatProxyString(proxy) {
  if (!proxy || !proxy.host || !proxy.port) return '';
  if (proxy.username) {
    return `${proxy.host}:${proxy.port}:${proxy.username}:${proxy.password || ''}`;
  }
  return `${proxy.host}:${proxy.port}`;
}

async function probeStickyProxySupport(parsedProxy, log) {
  if (!parsedProxy || !parsedProxy.username || !supportsStickySessionTag(parsedProxy.username)) {
    return { enabled: false, reason: 'No residential session/country tag in proxy username' };
  }
  if (!['http', 'https'].includes(String(parsedProxy.scheme || 'http').toLowerCase())) {
    return { enabled: false, reason: 'Sticky probe skipped for non-HTTP proxy scheme' };
  }
  const probeProxy = applyProxyStickySession(parsedProxy, `chk${crypto.randomBytes(3).toString('hex')}`);
  if (probeProxy.username === parsedProxy.username) {
    return { enabled: false, reason: 'Proxy username unchanged' };
  }
  log('Checking sticky proxy session (-session-...) support for parallel isolation...');
  let stickyRes = await inspectProxyLocation(probeProxy).catch(err => ({ ok: false, error: err.message }));
  if ((!stickyRes || !stickyRes.ok) && /timed out/i.test(String(stickyRes?.error || ''))) {
    // Residential proxy tunnel handshake can exceed first cold attempt; retry once before falling back
    stickyRes = await inspectProxyLocation(probeProxy).catch(err => ({ ok: false, error: err.message }));
  }
  if (stickyRes && stickyRes.ok) {
    log(`🔒 Sticky Session IP active! Each browser gets a unique IP (Sample: ${stickyRes.ip || '?'} · ${stickyRes.countryCode || '?'})`);
    return { enabled: true, sample: stickyRes };
  }
  const errMsg = String(stickyRes?.error || '');
  // Only disable sticky sessions if the original non-sticky proxy works AND sticky specifically got an auth/syntax rejection.
  // Never silently downgrade to rotating IPs on a transient ipwho.is timeout (that causes mid-signup IP swaps -> checkpoints).
  const isExplicitRejection = /407|auth|invalid|reject|forbidden|denied/i.test(errMsg);
  if (isExplicitRejection) {
    const origRes = await inspectProxyLocation(parsedProxy).catch(err => ({ ok: false, error: err.message }));
    if (origRes && origRes.ok) {
      log(`⚠️ Proxy rejected "-session-" tag (${errMsg}) — using original proxy (${origRes.ip || '?'} · ${origRes.countryCode || '?'})`);
      return { enabled: false, reason: errMsg || 'Provider rejected -session- tag' };
    }
  }
  log(`⚠️ Sticky probe unavailable (${errMsg || 'timeout'}) — keeping -session- active to lock 1 IP per browser`);
  return { enabled: true, reason: errMsg || 'Probe timeout fallback kept sticky' };
}

function logJob(job, msg) {
  const ts = new Date().toISOString().slice(11, 19);
  const line = `[${ts}] ${msg}`;
  job.logs.push(line);
  if (job.logs.length > 200) job.logs.shift();
  console.log(`[FBCreator:${job.id}] ${msg}`);
}

async function dismissCookieBanner(page, log = null) {
  try {
    const clicked = await page.evaluate(`(() => {
      const isVis = (el) => {
        if (!el || el.closest('[aria-hidden="true"], [hidden]')) return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1) return false;
        if (r.right <= 0 || r.left >= window.innerWidth || r.bottom <= 0 || r.top >= window.innerHeight) return false;
        const st = getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
      };

      const explicitCookieBtns = [
        'allow all cookies',
        'allow essential and optional cookies',
        'accept all cookies',
        'accept all',
        'allow cookies',
        'use free of charge',
        'consenti tutti i cookie',
        'consenti cookie essenziali e facoltativi',
        'accetta tutti i cookie',
        'accetta tutto',
        'usa gratis'
      ];

      // Scroll any cookie/consent modal container down so sticky footer buttons are unclipped & enabled
      for (const dlg of document.querySelectorAll('[role="dialog"], div')) {
        if (!dlg || dlg.scrollHeight <= dlg.clientHeight + 20) continue;
        const t = (dlg.innerText || '').toLowerCase();
        if (t.includes('allow the use of cookies') || t.includes('cookies from facebook') || t.includes('essential cookies')) {
          try { dlg.scrollTop = dlg.scrollHeight; } catch {}
        }
      }

      const scanDocument = (doc, offsetX = 0, offsetY = 0) => {
        const urlLower = (doc.location?.href || location.href).toLowerCase();
        const bodyLower = (doc.body?.innerText || '').toLowerCase();
        const clickables = Array.from(doc.querySelectorAll('button, [role="button"], a[role="button"], a[href], [tabindex="0"], input[type="submit"], input[type="button"], [role="radio"], label, span, div'));
        const directMatches = [];

        for (const rawEl of clickables) {
          if (!isVis(rawEl)) continue;
          const el = rawEl.matches('button, [role="button"], [tabindex="0"], a, input')
            ? rawEl
            : (rawEl.closest('button, [role="button"], [tabindex="0"], a') || rawEl);
          if (!isVis(el)) continue;
          if (el.disabled || el.closest('[aria-disabled="true"]')) continue;
          const txt = (el.innerText || el.value || el.getAttribute('aria-label') || rawEl.innerText || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          if (!txt) continue;
          const exactIdx = explicitCookieBtns.indexOf(txt);
          if (exactIdx !== -1) {
            const r = el.getBoundingClientRect();
            const isInteractive = el.matches('button, [role="button"], [tabindex="0"], a, input');
            directMatches.push({ el, score: exactIdx, isInteractive, area: r.width * r.height, text: txt });
          }
        }

        if (directMatches.length) {
          directMatches.sort((a, b) => {
            if (a.score !== b.score) return a.score - b.score;
            if (a.isInteractive !== b.isInteractive) return a.isInteractive ? -1 : 1;
            return a.area - b.area;
          });
          const chosen = directMatches[0].el;
          chosen.setAttribute('data-fc-cookie-target', '1');
          try { chosen.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
          const r = chosen.getBoundingClientRect();
          const cx = Math.min(window.innerWidth - 4, Math.max(4, offsetX + r.left + r.width / 2));
          const cy = Math.min(window.innerHeight - 4, Math.max(4, offsetY + r.top + r.height / 2));
          return { x: cx, y: cy, text: directMatches[0].text };
        }

        const hasOtpWords = bodyLower.includes('confirmation code') || bodyLower.includes('enter the code') || !!doc.querySelector('input[name="code"], input[id="code_in_cliff"]');
        const hasCookieContext = !hasOtpWords && (
          urlLower.includes('cookie') ||
          urlLower.includes('consent') ||
          bodyLower.includes('use of cookies') ||
          bodyLower.includes('essential and optional cookies') ||
          bodyLower.includes('cookies from meta') ||
          bodyLower.includes('free of charge with ads') ||
          bodyLower.includes('subscribe to use without ads') ||
          bodyLower.includes('utilizzo dei cookie') ||
          bodyLower.includes('cookie essenziali')
        );
        if (!hasCookieContext) return null;

        const ctxBtns = ['agree', 'confirm', 'continue', 'save', 'ok', 'continua', 'conferma', 'accetta', 'consenti', 'salva'];
        for (const el of doc.querySelectorAll('button, [role="button"], [tabindex="0"], input[type="submit"], input[type="button"]')) {
          if (!isVis(el)) continue;
          if (el.disabled || el.closest('[aria-disabled="true"]')) continue;
          const txt = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          if (ctxBtns.includes(txt)) {
            const r = el.getBoundingClientRect();
            if (r.width >= 45 && r.height >= 20) {
              el.setAttribute('data-fc-cookie-target', '1');
              try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
              const cr = el.getBoundingClientRect();
              const cx = Math.min(window.innerWidth - 4, Math.max(4, offsetX + cr.left + cr.width / 2));
              const cy = Math.min(window.innerHeight - 4, Math.max(4, offsetY + cr.top + cr.height / 2));
              return { x: cx, y: cy, text: txt };
            }
          }
        }
        return null;
      };

      const mainHit = scanDocument(document, 0, 0);
      if (mainHit) return mainHit;

      for (const frame of document.querySelectorAll('iframe')) {
        try {
          if (!frame.contentDocument) continue;
          const fr = frame.getBoundingClientRect();
          if (fr.width < 100 || fr.height < 100) continue;
          const hit = scanDocument(frame.contentDocument, fr.left, fr.top);
          if (hit) return hit;
        } catch {}
      }
      return null;
    })()`).catch(() => null);

    if (clicked && clicked.x > 0) {
      if (typeof page.mouseMove === 'function') await page.mouseMove(clicked.x, clicked.y);
      await page.waitForTimeout(120);
      await page.mouseClick(clicked.x, clicked.y);
      await page.waitForTimeout(350);

      // Backup DOM click if sticky/clipped modal didn't dismiss on mouse coordinates alone
      await page.evaluate(`(() => {
        const targets = [];
        const mainEl = document.querySelector('[data-fc-cookie-target="1"]');
        if (mainEl) targets.push(mainEl);
        for (const frame of document.querySelectorAll('iframe')) {
          try {
            const fe = frame.contentDocument?.querySelector('[data-fc-cookie-target="1"]');
            if (fe) targets.push(fe);
          } catch {}
        }
        for (const el of targets) {
          el.removeAttribute('data-fc-cookie-target');
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            try { el.click(); } catch {}
          }
        }
      })()`).catch(() => {});

      if (typeof log === 'function') log(`🍪 Cookie / EU consent: clicked "${clicked.text}"...`);
      await page.waitForTimeout(1200);
      return true;
    }
  } catch {}
  return false;
}

const FB_SIGNUP_URL = 'https://www.facebook.com/reg/';
const FB_LIMITED_SIGNUP_URL = 'https://limited.facebook.com/reg/';
const FB_FILTER_REG_URL = 'https://www.facebook.com/reg/?entry_point=login';

async function locateNameInputs(page) {
  return page.evaluate(`(() => {
    function isVisibleInput(el) {
      if (!el || el.closest('[aria-hidden="true"], [hidden]')) return false;
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image'].includes(t)) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 20 || r.height <= 14) return false;
      if (r.right <= 0 || r.left >= window.innerWidth) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
    }

    function getAssociatedText(el) {
      const parts = [];
      if (el.name) parts.push(el.name);
      if (el.id) parts.push(el.id);
      if (el.placeholder) parts.push(el.placeholder);
      if (el.autocomplete) parts.push(el.autocomplete);
      const aria = el.getAttribute('aria-label');
      if (aria) parts.push(aria);
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        for (const id of labelledBy.split(/\\s+/)) {
          const ref = document.getElementById(id);
          if (ref && ref.innerText) parts.push(ref.innerText);
        }
      }
      if (el.labels && el.labels.length) {
        for (const lbl of el.labels) {
          if (lbl.innerText) parts.push(lbl.innerText);
        }
      }
      let cur = el.parentElement;
      for (let i = 0; i < 4 && cur; i++) {
        const txt = (cur.innerText || '').trim();
        if (txt && txt.length <= 80) parts.push(txt);
        cur = cur.parentElement;
      }
      return parts.join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
    }

    const inputs = Array.from(document.querySelectorAll('input')).filter(isVisibleInput);
    let fn = null;
    let ln = null;

    for (const el of inputs) {
      const meta = getAssociatedText(el);
      if (!fn && (el.name === 'firstname' || el.autocomplete === 'given-name' || meta.includes('first name'))) {
        fn = el;
      } else if (!ln && (el.name === 'lastname' || el.autocomplete === 'family-name' || meta.includes('last name') || meta.includes('surname'))) {
        ln = el;
      }
    }

    if ((!fn || !ln) && inputs.length >= 2) {
      const bodyText = (document.body?.innerText || '').toLowerCase();
      if (bodyText.includes('first name') || bodyText.includes('surname') || bodyText.includes('last name') || bodyText.includes("what's your name")) {
        const withRect = inputs.map(el => ({ el, r: el.getBoundingClientRect() }));
        for (let i = 0; i < withRect.length - 1; i++) {
          const a = withRect[i];
          const b = withRect[i + 1];
          if (Math.abs(a.r.top - b.r.top) < 35 && a.r.left < b.r.left) {
            fn = fn || a.el;
            ln = ln || b.el;
            break;
          }
        }
        if (!fn) fn = inputs[0];
        if (!ln) ln = inputs.find(x => x !== fn) || null;
      }
    }

    function boxInfo(el, tag) {
      if (!el) return null;
      el.setAttribute('data-fc-target', tag);
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }

    const fnBox = boxInfo(fn, 'first');
    const lnBox = boxInfo(ln, 'last');
    return { found: !!(fnBox && lnBox), fn: fnBox, ln: lnBox };
  })()`, 3500).catch(() => ({ found: false, fn: null, ln: null }));
}

function isTemporaryIpBlockText(lower = '') {
  const t = String(lower || '').toLowerCase();
  return (
    t.includes('temporarily blocked') ||
    t.includes('misusing this feature') ||
    t.includes('going too fast') ||
    t.includes('significantly slow down') ||
    t.includes('engaging in behaviour that may be considered annoying')
  );
}

function isFeatureLimitText(lower = '') {
  const t = String(lower || '').toLowerCase();
  return (
    isTemporaryIpBlockText(t) ||
    t.includes('we limit how often you can') ||
    t.includes("you can't use this feature") ||
    t.includes('protect the community from spam')
  );
}

async function handleFeatureLimitScreen(page, log, { instantExit = false } = {}) {
  const state = await page.evaluate(() => ({
    url: location.href,
    lower: (document.body?.innerText || '').toLowerCase()
  }), 3500).catch(() => ({ url: '', lower: '' }));
  if (!isFeatureLimitText(state.lower)) return 'none';

  if (isTemporaryIpBlockText(state.lower)) {
    if (typeof log === 'function') {
      log('🚨 Facebook IP Block detected ("You\'re Temporarily Blocked — misusing this feature by going too fast")!');
    }
    return 'ip_blocked';
  }

  if (instantExit) {
    if (typeof log === 'function') {
      log('⚠️ Facebook showed rate-limit notice ("We limit how often you can...") — closing browser immediately...');
    }
    return 'still_limited';
  }

  if (typeof log === 'function') {
    log('⚠️ Facebook showed rate-limit notice ("We limit how often you can...") — clicking "OK"...');
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const okTarget = await page.evaluate(`(() => {
      const matches = [];
      for (const el of document.querySelectorAll('a, button, [role="button"], input[type="submit"], input[type="button"], [tabindex]')) {
        if (!el.offsetWidth || !el.offsetHeight || el.closest('[aria-hidden="true"], [hidden]')) continue;
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
        const r = el.getBoundingClientRect();
        if (r.width < 24 || r.height < 18 || r.right <= 0 || r.left >= window.innerWidth) continue;
        const txt = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        if (txt === 'ok' || txt === 'got it' || txt === 'close') {
          const isExactOk = txt === 'ok';
          const isInteractive = el.matches('a, button, [role="button"], input[type="submit"], input[type="button"]');
          matches.push({ el, isExactOk, isInteractive, area: r.width * r.height });
        }
      }
      if (!matches.length) return null;
      matches.sort((a, b) => {
        if (a.isExactOk !== b.isExactOk) return a.isExactOk ? -1 : 1;
        if (a.isInteractive !== b.isInteractive) return a.isInteractive ? -1 : 1;
        return a.area - b.area;
      });
      const chosen = matches[0].el;
      chosen.setAttribute('data-fc-limit-ok', '1');
      chosen.scrollIntoView({ block: 'center' });
      const r = chosen.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, tag: chosen.tagName };
    })()`).catch(() => null);

    if (okTarget && okTarget.x > 0) {
      if (typeof page.touchTap === 'function') {
        await page.touchTap(okTarget.x, okTarget.y);
        await page.waitForTimeout(80);
      }
      if (typeof page.mouseMove === 'function') {
        await page.mouseMove(okTarget.x, okTarget.y);
        await page.waitForTimeout(70);
      }
      await page.mouseClick(okTarget.x, okTarget.y);
      await page.evaluate(`(() => {
        const el = document.querySelector('[data-fc-limit-ok="1"]');
        if (!el) return;
        try { el.click(); } catch {}
        const form = el.closest('form');
        if (form) {
          try {
            if (typeof form.requestSubmit === 'function' && el.matches('button, input[type="submit"]')) form.requestSubmit(el);
            else form.submit();
          } catch {}
        } else if (el.tagName === 'A' && el.href) {
          location.href = el.href;
        }
        el.removeAttribute('data-fc-limit-ok');
      })()`).catch(() => {});
    } else {
      break;
    }

    await page.waitForTimeout(900);
    const after = await page.evaluate(() => ({
      url: location.href,
      lower: (document.body?.innerText || '').toLowerCase()
    }), 3500).catch(() => ({ url: '', lower: '' }));
    if (!isFeatureLimitText(after.lower)) {
      if (typeof log === 'function') log('✅ Clicked "OK" on rate-limit notice — continuing signup flow...');
      return 'dismissed';
    }
  }
  return 'still_limited';
}

async function waitForSignupForm(page, log, signupUrl = FB_SIGNUP_URL, { timeoutMs = 45000, instantRateLimitExit = false, job = null } = {}) {
  const formScanStartedAt = Date.now();
  let deadline = formScanStartedAt + timeoutMs;
  let lastClickAt = 0;
  let netRetries = 0;
  let diagLogged = false;

  while (Date.now() < deadline) {
    deadline += await waitIfPaused(job, job?.preOtpSignal);
    if (job?.controller?.signal?.aborted) throw new Error('Cancelled by user');
    if (job?.preOtpSignal?.aborted) throw new Error('AUTO_PAUSE_IP_CLOSE');
    // Detect browser / proxy connection error pages and retry rotating proxy up to 3 times
    const errCode = await page.evaluate(`(() => {
      if (location.href.startsWith('chrome-error://')) {
        const t = document.body?.innerText || '';
        const m = t.match(/ERR_[A-Z0-9_]+/);
        return m ? m[0] : 'CHROME_NETWORK_ERROR';
      }
      return null;
    })()`).catch(() => null);
    if (errCode) {
      if (netRetries < 3 && ['ERR_TUNNEL_CONNECTION_FAILED', 'ERR_PROXY_CONNECTION_FAILED', 'ERR_CONNECTION_CLOSED', 'ERR_CONNECTION_RESET', 'ERR_TIMED_OUT', 'CHROME_NETWORK_ERROR'].includes(errCode)) {
        netRetries++;
        log(`⚠️ Proxy tunnel blip (${errCode}) on rotating IP — retrying (${netRetries}/3)...`);
        await page.waitForTimeout(1500);
        await page.goto(signupUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(2000);
        continue;
      }
      throw new Error(`Browser failed to reach facebook.com (${errCode}). Check your proxy connection or credentials.`);
    }

    await dismissCookieBanner(page);

    const flState = await handleFeatureLimitScreen(page, log, { instantExit: instantRateLimitExit });
    if (flState === 'ip_blocked' || flState === 'still_limited') {
      return { found: false, rateLimited: true, isIpBlocked: flState === 'ip_blocked' };
    }
    if (flState === 'dismissed') {
      await page.waitForTimeout(700);
      const afterOkName = await locateNameInputs(page);
      if (!afterOkName || !afterOkName.found) {
        await page.evaluate('window.onbeforeunload = null; window.addEventListener("beforeunload", function(e){ e.stopImmediatePropagation(); }, true);', 1500).catch(() => {});
        await page.session?.send?.('Page.handleJavaScriptDialog', { accept: true }, 1500).catch(() => {});
        await page.goto(signupUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(350);
      }
    }

    const located = await locateNameInputs(page);
    if (located && located.found) {
      // Settle 2-3s from signup page open before typing Name so page scripts finish without slow full-load blocking
      const targetSettleMs = 2200 + Math.floor(Math.random() * 1000);
      const elapsedMs = Date.now() - formScanStartedAt;
      const waitMoreMs = elapsedMs < targetSettleMs ? (targetSettleMs - elapsedMs) : 250;
      if (waitMoreMs > 0) await page.waitForTimeout(waitMoreMs);
      const flAfterWait = await handleFeatureLimitScreen(page, log, { instantExit: instantRateLimitExit });
      if (flAfterWait === 'ip_blocked' || flAfterWait === 'still_limited') {
        return { found: false, rateLimited: true, isIpBlocked: flAfterWait === 'ip_blocked' };
      }
      const reLocated = await locateNameInputs(page);
      if (reLocated && reLocated.found) {
        return reLocated;
      }
      continue;
    }

    // Handle desktop landing ("Create new account") AND mobile Meta splash ("Get started")
    if (Date.now() - lastClickAt > 3500) {
      const btnInfo = await page.evaluate(`(() => {
        const selectors = [
          'a[data-testid="open-registration-form-button"]',
          'a[href*="/r.php"]',
          'a[href*="/reg"]',
          'div[role="button"]',
          'a[role="button"]',
          'button'
        ];
        const hits = [];
        for (const sel of selectors) {
          for (const el of document.querySelectorAll(sel)) {
            if (!el.offsetWidth || !el.offsetHeight) continue;
            if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
            const txt = (el.innerText || el.textContent || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
            let priority = 0;
            if (
              el.matches('a[data-testid="open-registration-form-button"]') ||
              txt === 'create new account' ||
              txt === 'create a new account' ||
              txt === 'create account' ||
              txt.includes('create new account')
            ) {
              priority = 1;
            } else if (txt === 'get started' || txt === 'sign up for facebook') {
              priority = 2;
            }
            if (priority > 0) {
              const r = el.getBoundingClientRect();
              hits.push({ el, priority, area: r.width * r.height, text: txt });
            }
          }
        }
        if (!hits.length) return null;
        hits.sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : b.area - a.area));
        const chosen = hits[0].el;
        chosen.scrollIntoView({ block: 'center' });
        const r = chosen.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: hits[0].text };
      })()`).catch(() => null);

      if (btnInfo && btnInfo.x > 0) {
        log(`Found "${btnInfo.text}" button. Clicking via mouse...`);
        if (typeof page.mouseMove === 'function') await page.mouseMove(btnInfo.x, btnInfo.y);
        await page.waitForTimeout(150);
        await page.mouseClick(btnInfo.x, btnInfo.y);
        lastClickAt = Date.now();
        await page.waitForTimeout(1800);
        continue;
      }
    }

    await page.waitForTimeout(350);
    if (!diagLogged && Date.now() > deadline - 37000) {
      diagLogged = true;
      const diag = await page.evaluate(() => ({
        url: location.href,
        inputs: document.querySelectorAll('input').length,
        w: window.innerWidth
      }), 2000).catch(() => null);
      if (diag) {
        log(`⏳ Still scanning signup form (url=${diag.url}, inputs=${diag.inputs}, viewportW=${diag.w})...`);
      }
    }
  }

  return await locateNameInputs(page);
}

async function fillNameFieldHuman(page, tag, value, { fastPaste = false } = {}) {
  const selector = `[data-fc-target="${tag}"]`;
  const rect = await page.evaluate(`((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })(${JSON.stringify(selector)})`).catch(() => null);

  if (!rect) return false;

  const clickX = rect.x + (Math.random() * 4 - 2);
  const clickY = rect.y + (Math.random() * 3 - 1.5);
  if (fastPaste) {
    await page.mouseClick(clickX, clickY);
    await page.waitForTimeout(50);
    await page.evaluate(`((sel) => {
      const el = document.querySelector(sel);
      if (el) {
        el.focus();
        if (document.activeElement !== el) el.click();
        if (el.value) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          if (setter) setter.call(el, '');
          else el.value = '';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
    })(${JSON.stringify(selector)})`).catch(() => {});

    if (typeof page.insertText === 'function') {
      await page.insertText(value);
      await page.waitForTimeout(60);
      await page.evaluate(`((sel) => {
        const el = document.querySelector(sel);
        if (el) {
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      })(${JSON.stringify(selector)})`).catch(() => {});
    }
  } else {
    // Human-like mouse move, hover pause, click with subtle natural jitter, and typing
    if (typeof page.mouseMove === 'function') {
      await page.mouseMove(clickX, clickY);
      await page.waitForTimeout(140 + Math.floor(Math.random() * 160));
    }
    await page.mouseClick(clickX, clickY);
    await page.waitForTimeout(280 + Math.floor(Math.random() * 220));

    await page.evaluate(`((sel) => {
      const el = document.querySelector(sel);
      if (el) {
        el.focus();
        if (document.activeElement !== el) el.click();
      }
    })(${JSON.stringify(selector)})`).catch(() => {});

    if (typeof page.humanType === 'function') {
      await page.humanType(value, 75, 165);
    } else {
      await page.keyboardType(value, 95);
    }
    await page.waitForTimeout(350);
  }

  // Verify value was entered/pasted; if React blocked or missed characters, set cleanly
  const currentVal = await page.evaluate(`((sel) => {
    const el = document.querySelector(sel);
    return el ? el.value : '';
  })(${JSON.stringify(selector)})`).catch(() => '');

  if (currentVal !== value) {
    await page.evaluate(`((sel, val) => {
      const el = document.querySelector(sel);
      if (!el) return;
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: val }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })(${JSON.stringify(selector)}, ${JSON.stringify(value)})`).catch(() => {});
  }

  return true;
}

async function selectMetaDropdown(page, {
  triggerLabels = [],
  optionTokens = [],
  nativeSelector = '',
  nativeValueCandidates = []
}) {
  // 1. Check native <select> first (classic Facebook signup fallback)
  if (nativeSelector) {
    const nativeDone = await page.evaluate(`((sel, candidates) => {
      const el = document.querySelector(sel);
      if (!el || !el.offsetWidth || !el.offsetHeight) return false;
      const opts = Array.from(el.options || []);
      const match = opts.find(o => {
        const v = String(o.value || '').trim().toLowerCase();
        const t = String(o.textContent || '').trim().toLowerCase();
        return candidates.includes(v) || candidates.includes(t);
      });
      if (!match) return false;
      el.focus();
      match.selected = true;
      el.value = match.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })(${JSON.stringify(nativeSelector)}, ${JSON.stringify(nativeValueCandidates.map(s => String(s).toLowerCase()))})`).catch(() => false);

    if (nativeDone) return true;
  }

  // 2. Locate Meta custom React dropdown / combobox trigger
  const interactiveOnly = triggerLabels.some(l => l.includes('gender'));
  const triggerRect = await page.evaluate(`((labels, interactiveOnly) => {
    const primaryEls = Array.from(document.querySelectorAll('[role="combobox"], select, [aria-haspopup], [role="button"], button, [tabindex]'));
    const allEls = interactiveOnly
      ? primaryEls
      : (primaryEls.length ? [...primaryEls, ...Array.from(document.querySelectorAll('div, span, label'))] : Array.from(document.querySelectorAll('div, span, label')));
    const matches = [];
    for (const el of allEls) {
      if (!el.offsetWidth || !el.offsetHeight || el.closest('[aria-hidden="true"], [hidden]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 55 || r.height < 24 || r.height > 95) continue;
      if (r.right <= 0 || r.left >= window.innerWidth) continue;
      const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      const aria = (el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      const isExact = labels.some(lbl => txt === lbl || aria === lbl);
      const isPartial = !isExact && labels.some(lbl => (txt && txt.includes(lbl) && txt.length <= lbl.length + 14) || aria.includes(lbl));
      if (isExact || isPartial) {
        const hasInteractive = el.matches('[role="combobox"], [role="button"], button, [aria-haspopup], [tabindex]');
        matches.push({ el, exact: isExact, hasInteractive, area: r.width * r.height });
      }
    }
    if (!matches.length) return null;
    matches.sort((a, b) => {
      if (a.exact !== b.exact) return a.exact ? -1 : 1;
      if (a.hasInteractive !== b.hasInteractive) return a.hasInteractive ? -1 : 1;
      return a.area - b.area;
    });
    const target = matches[0].el;
    target.scrollIntoView({ block: 'center' });
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })(${JSON.stringify(triggerLabels.map(s => String(s).toLowerCase()))}, ${Boolean(interactiveOnly)})`).catch(() => null);

  if (!triggerRect) return false;

  // Move mouse & open dropdown
  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(triggerRect.x, triggerRect.y);
    await page.waitForTimeout(100 + Math.floor(Math.random() * 120));
  }
  await page.mouseClick(triggerRect.x, triggerRect.y);
  await page.waitForTimeout(550);

  // 3. Wait for popup option and scroll it into view
  const normalizedTokens = optionTokens.map(t => String(t).trim().toLowerCase());
  let optionRect = null;
  const optDeadline = Date.now() + 4500;

  while (Date.now() < optDeadline) {
    optionRect = await page.evaluate(`((tokens) => {
      const roleEls = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="listbox"] [role="button"], [role="menu"] [role="button"], [role="dialog"] [role="button"]'));
      const listboxItems = Array.from(document.querySelectorAll('[role="listbox"] div, [role="listbox"] span, [role="menu"] div, [role="menu"] span, li'));
      const priorityPool = [...roleEls, ...listboxItems];
      const searchList = (els) => {
        const found = [];
        for (const el of els) {
          if (!el.offsetWidth || !el.offsetHeight) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 20 || r.height < 16 || r.height > 85) continue;
          const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          if (!txt) continue;
          if (tokens.includes(txt)) {
            const isRole = el.matches('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"]');
            found.push({ el, isRole, area: r.width * r.height });
          }
        }
        return found;
      };

      let matches = searchList(priorityPool);
      if (!matches.length) {
        matches = searchList(Array.from(document.querySelectorAll('div, span, li, a, button')));
      }
      if (!matches.length) return null;
      matches.sort((a, b) => (a.isRole === b.isRole ? a.area - b.area : (a.isRole ? -1 : 1)));
      const chosen = matches[0].el;
      chosen.setAttribute('data-fc-opt-target', '1');
      chosen.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = chosen.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })(${JSON.stringify(normalizedTokens)})`).catch(() => null);

    if (optionRect && optionRect.x > 0 && optionRect.y > 0) break;
    await page.waitForTimeout(250);
  }

  if (!optionRect) return false;

  await page.waitForTimeout(140);
  // Re-measure after scrollIntoView settled
  const freshRect = await page.evaluate(`(() => {
    const el = document.querySelector('[data-fc-opt-target="1"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`).catch(() => optionRect) || optionRect;

  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(freshRect.x, freshRect.y);
    await page.waitForTimeout(90 + Math.floor(Math.random() * 110));
  }
  await page.mouseClick(freshRect.x, freshRect.y);
  await page.waitForTimeout(350);

  // Clean up marker & fallback DOM click if popup is still open
  await page.evaluate(`(() => {
    const el = document.querySelector('[data-fc-opt-target="1"]');
    if (el) {
      if (el.offsetWidth > 0 && el.offsetHeight > 0 && document.querySelector('[role="listbox"], [role="menu"]')) {
        el.click();
      }
      el.removeAttribute('data-fc-opt-target');
    }
  })()`).catch(() => {});

  return true;
}

async function fillBirthdaySmart(page, birthday) {
  // Handle native HTML5 <input type="date"> if rendered by Android Mobile signup UI
  const dateInputDone = await page.evaluate(`((isoDate) => {
    const el = document.querySelector('input[type="date"]');
    if (!el || !el.offsetWidth || !el.offsetHeight) return false;
    el.scrollIntoView({ block: 'center' });
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(el, isoDate);
    else el.value = isoDate;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value === isoDate;
  })(${JSON.stringify(`${birthday.year}-${String(birthday.monthNum).padStart(2, '0')}-${String(birthday.day).padStart(2, '0')}`)})`).catch(() => false);

  if (dateInputDone) {
    await clickButtonByTexts(page, ['set'], ['set']).catch(() => {});
    return { monthOk: true, dayOk: true, yearOk: true };
  }

  // Handle "Date of birth (DD/MM/YYYY)" or "(MM/DD/YYYY)" text/masked inputs on m.facebook.com/reg/
  const dobTextInfo = await page.evaluate(`(() => {
    const isVis = (el) => {
      if (!el || el.closest('[aria-hidden="true"], [hidden]')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 16 && r.right > 0 && r.left < window.innerWidth;
    };
    const inputs = Array.from(document.querySelectorAll('input')).filter(el => {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      return ['text', 'tel', 'number', ''].includes(t) && isVis(el);
    });
    for (const el of inputs) {
      const wrapTxt = (el.closest('label, div')?.innerText || '').toLowerCase();
      const meta = [el.getAttribute('aria-label'), el.placeholder, el.name, wrapTxt].join(' ').toLowerCase();
      if (/date of birth|dd\\/mm\\/yyyy|mm\\/dd\\/yyyy|yyyy\\/mm\\/dd/.test(meta)) {
        el.setAttribute('data-fc-target', 'dobtext');
        const fmt = /mm\\s*\\/\\s*dd/i.test(meta) ? 'mdy' : 'dmy';
        return { found: true, fmt };
      }
    }
    return { found: false };
  })()`).catch(() => ({ found: false }));

  if (dobTextInfo && dobTextInfo.found) {
    const dd = String(birthday.day).padStart(2, '0');
    const mm = String(birthday.monthNum).padStart(2, '0');
    const yyyy = String(birthday.year);
    const dobFormatted = dobTextInfo.fmt === 'mdy' ? `${mm}/${dd}/${yyyy}` : `${dd}/${mm}/${yyyy}`;
    const ok = await fillNameFieldHuman(page, 'dobtext', dobFormatted);
    const curVal = await page.evaluate(`document.querySelector('[data-fc-target="dobtext"]')?.value || ''`).catch(() => '');
    if (!String(curVal).includes(yyyy)) {
      const dobDigits = dobTextInfo.fmt === 'mdy' ? `${mm}${dd}${yyyy}` : `${dd}${mm}${yyyy}`;
      await fillNameFieldHuman(page, 'dobtext', dobDigits);
    }
    return { monthOk: ok, dayOk: ok, yearOk: ok };
  }

  const monthOk = await selectMetaDropdown(page, {
    triggerLabels: ['month', 'birth month'],
    optionTokens: [birthday.monthName, birthday.monthAbbr, String(birthday.monthNum), String(birthday.monthNum).padStart(2, '0')],
    nativeSelector: 'select[name="birthday_month"], #month',
    nativeValueCandidates: [String(birthday.monthNum), birthday.monthName, birthday.monthAbbr]
  });
  await page.waitForTimeout(250 + Math.floor(Math.random() * 200));
  const dayOk = await selectMetaDropdown(page, {
    triggerLabels: ['day', 'birth day'],
    optionTokens: [String(birthday.day), String(birthday.day).padStart(2, '0')],
    nativeSelector: 'select[name="birthday_day"], #day',
    nativeValueCandidates: [String(birthday.day)]
  });
  await page.waitForTimeout(250 + Math.floor(Math.random() * 200));
  const yearOk = await selectMetaDropdown(page, {
    triggerLabels: ['year', 'birth year'],
    optionTokens: [String(birthday.year)],
    nativeSelector: 'select[name="birthday_year"], #year',
    nativeValueCandidates: [String(birthday.year)]
  });
  return { monthOk, dayOk, yearOk };
}

async function detectSignupControls(page) {
  return page.evaluate(`(() => {
    const isVis = (el) => {
      if (!el || el.closest('[aria-hidden="true"], [hidden]')) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      if (r.right <= 0 || r.left >= window.innerWidth) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
    };
    const hasBirthday =
      isVis(document.querySelector('input[type="date"], select[name="birthday_month"], #month, select[name="birthday_day"], #day')) ||
      Array.from(document.querySelectorAll('[role="combobox"], [role="button"], button, label, input')).some(el => {
        if (!isVis(el)) return false;
        const txt = (el.innerText || el.getAttribute('aria-label') || el.placeholder || '').trim().toLowerCase();
        return txt === 'month' || txt === 'day' || txt === 'year' || txt.includes('birthday') || txt.includes('date of birth') || /dd\\s*\\/\\s*mm|mm\\s*\\/\\s*dd/.test(txt);
      });
    const hasGender =
      isVis(document.querySelector('input[type="radio"][name="sex"], select[name="preferred_pronoun"]')) ||
      Array.from(document.querySelectorAll('[role="combobox"], [role="radio"], [role="button"], label, button, div, span')).some(el => {
        if (!isVis(el)) return false;
        const txt = (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        return txt === 'female' || txt === 'male' || txt === 'select your gender' || txt === 'gender';
      });
    const inputs = Array.from(document.querySelectorAll('input')).filter(el => {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      return !['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image'].includes(t) && isVis(el);
    });
    const hasPassword = inputs.some(el => (el.type || '').toLowerCase() === 'password' || (el.name || '').includes('passwd'));
    const hasPhone = inputs.some(el => {
      const meta = [el.name, el.placeholder, el.getAttribute('aria-label')].join(' ').toLowerCase();
      return el.name === 'reg_email__' || el.type === 'tel' || meta.includes('mobile') || meta.includes('phone') || meta.includes('email');
    });
    return { hasBirthday, hasGender, hasPhone, hasPassword };
  })()`).catch(() => ({ hasBirthday: false, hasGender: false, hasPhone: false, hasPassword: false }));
}

async function selectGender(page, gender = 'female') {
  const isMale = String(gender || '').toLowerCase() === 'male';
  const wantedLabel = isMale ? 'male' : 'female';
  const sexValue = isMale ? '2' : '1';

  // 1. Direct radio / card / label option FIRST (handles limited.facebook.com, m.facebook.com & classic /reg/)
  const radioTarget = await page.evaluate(`((wanted, sexVal) => {
    const isVis = (el) => {
      if (!el || el.closest('[aria-hidden="true"], [hidden]')) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      if (r.right <= 0 || r.left >= window.innerWidth) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
    };
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();

    // Clean stale attributes
    document.querySelectorAll('[data-fc-gender-target], [data-fc-gender-radio]').forEach(n => {
      n.removeAttribute('data-fc-gender-target');
      n.removeAttribute('data-fc-gender-radio');
    });

    // 1a. Match any <input type="radio"> (even if visually hidden/styled inside a <label> or row)
    const allRadios = Array.from(document.querySelectorAll('input[type="radio"]'));
    let matchedRadio = document.querySelector('input[type="radio"][name="sex"][value="' + sexVal + '"]');
    if (!matchedRadio) {
      for (const rEl of allRadios) {
        if (rEl.closest('[aria-hidden="true"], [hidden]')) continue;
        const val = norm(rEl.value);
        const aria = norm(rEl.getAttribute('aria-label'));
        const idLbl = rEl.id ? document.querySelector('label[for="' + CSS.escape(rEl.id) + '"]') : null;
        const wrapLbl = rEl.closest('label');
        const rowWrap = rEl.closest('[role="radio"], [role="button"], li, div');
        const lblText = norm((idLbl || wrapLbl)?.innerText);
        const rowText = norm(rowWrap?.innerText);
        if (
          val === wanted ||
          aria === wanted ||
          lblText === wanted ||
          rowText === wanted
        ) {
          matchedRadio = rEl;
          break;
        }
      }
    }

    if (matchedRadio) {
      matchedRadio.setAttribute('data-fc-gender-radio', '1');
      const idLbl = matchedRadio.id ? document.querySelector('label[for="' + CSS.escape(matchedRadio.id) + '"]') : null;
      const clickHost = (idLbl && isVis(idLbl))
        ? idLbl
        : ((matchedRadio.closest('label, [role="radio"]') && isVis(matchedRadio.closest('label, [role="radio"]')))
            ? matchedRadio.closest('label, [role="radio"]')
            : (isVis(matchedRadio) ? matchedRadio : matchedRadio.parentElement));
      if (clickHost && isVis(clickHost)) {
        clickHost.setAttribute('data-fc-gender-target', '1');
        clickHost.scrollIntoView({ block: 'center' });
        const rr = matchedRadio.getBoundingClientRect();
        const hr = clickHost.getBoundingClientRect();
        const radioVis = isVis(matchedRadio);
        return {
          x: radioVis ? (rr.left + rr.width / 2) : (hr.left + Math.min(48, hr.width * 0.3)),
          y: radioVis ? (rr.top + rr.height / 2) : (hr.top + hr.height / 2),
          altX: hr.right > 40 ? (hr.right - 26) : (hr.left + hr.width / 2),
          altY: hr.top + hr.height / 2,
          hasRadio: true
        };
      }
    }

    // 1b. Pure ARIA [role="radio"] / Bloks / MBasic row without <input type="radio">
    const interactive = Array.from(document.querySelectorAll('[role="radio"], label, [role="button"], button, div, span'));
    const hits = [];
    for (const el of interactive) {
      if (!isVis(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.height < 20 || r.height > 105 || r.width < 36) continue;
      const txt = norm(el.innerText || el.getAttribute('aria-label'));
      if (txt === wanted) {
        const isRole = el.matches('[role="radio"], label, [role="button"], button') || !!el.querySelector('input[type="radio"], [role="radio"]');
        // Check if sibling/parent wrapper forms the whole gender row (text + radio circle)
        const parentRow = el.closest('[role="radio"], label') || el.parentElement;
        const pr = parentRow && isVis(parentRow) ? parentRow.getBoundingClientRect() : null;
        const rowTarget = (pr && pr.height >= 24 && pr.height <= 105 && norm(parentRow.innerText) === wanted) ? parentRow : el;
        const tr = rowTarget.getBoundingClientRect();
        hits.push({ el: rowTarget, isRole: isRole || rowTarget.matches('[role="radio"], label'), area: tr.width * tr.height });
      }
    }
    if (!hits.length) return null;
    hits.sort((a, b) => {
      if (a.isRole !== b.isRole) return a.isRole ? -1 : 1;
      return b.area - a.area;
    });
    const chosen = hits[0].el;
    chosen.setAttribute('data-fc-gender-target', '1');
    chosen.scrollIntoView({ block: 'center' });
    const r = chosen.getBoundingClientRect();
    return {
      x: r.left + Math.min(54, r.width * 0.35),
      y: r.top + r.height / 2,
      altX: r.width > 120 ? (r.right - 26) : (r.left + r.width / 2),
      altY: r.top + r.height / 2,
      hasRadio: false
    };
  })(${JSON.stringify(wantedLabel)}, ${JSON.stringify(sexValue)})`).catch(() => null);

  if (radioTarget) {
    const checkSelection = async () => page.evaluate(`((wanted, sexVal) => {
      const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      const target = document.querySelector('[data-fc-gender-target="1"]');
      const radioInp =
        document.querySelector('[data-fc-gender-radio="1"]') ||
        target?.querySelector('input[type="radio"]') ||
        document.querySelector('input[type="radio"][name="sex"][value="' + sexVal + '"]');
      if (radioInp) {
        return { verified: !!radioInp.checked, hasControl: true };
      }
      if (target && (target.getAttribute('aria-checked') === 'true' || target.querySelector('[aria-checked="true"]'))) {
        return { verified: true, hasControl: true };
      }
      const anyCheckedAria = Array.from(document.querySelectorAll('[role="radio"][aria-checked="true"]')).some(el => {
        return norm(el.innerText || el.getAttribute('aria-label')).includes(wanted);
      });
      if (anyCheckedAria) return { verified: true, hasControl: true };
      const hasAnyRadio = document.querySelectorAll('input[type="radio"], [role="radio"]').length > 0;
      return { verified: false, hasControl: hasAnyRadio };
    })(${JSON.stringify(wantedLabel)}, ${JSON.stringify(sexValue)})`).catch(() => ({ verified: false, hasControl: false }));

    if (typeof page.mouseMove === 'function') await page.mouseMove(radioTarget.x, radioTarget.y);
    await page.waitForTimeout(80);
    await page.mouseClick(radioTarget.x, radioTarget.y);
    await page.waitForTimeout(220);

    let selState = await checkSelection();

    // Retry with touchTap / right-side radio circle / native radio event if first click wasn't registered
    if (!selState.verified) {
      if (typeof page.touchTap === 'function') {
        await page.touchTap(radioTarget.altX, radioTarget.altY).catch(() => {});
        await page.waitForTimeout(160);
      }
      selState = await checkSelection();
    }

    if (!selState.verified) {
      await page.mouseClick(radioTarget.altX, radioTarget.altY).catch(() => {});
      await page.waitForTimeout(160);
      selState = await checkSelection();
    }

    if (!selState.verified) {
      await page.evaluate(`((sexVal) => {
        const target = document.querySelector('[data-fc-gender-target="1"]');
        const radioInp =
          document.querySelector('[data-fc-gender-radio="1"]') ||
          target?.querySelector('input[type="radio"]') ||
          document.querySelector('input[type="radio"][name="sex"][value="' + sexVal + '"]');
        if (radioInp) {
          radioInp.focus();
          radioInp.click();
          if (!radioInp.checked) {
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked')?.set;
            if (setter) setter.call(radioInp, true);
            else radioInp.checked = true;
            radioInp.dispatchEvent(new Event('input', { bubbles: true }));
            radioInp.dispatchEvent(new Event('change', { bubbles: true }));
          }
        } else if (target) {
          const clickEl = target.querySelector('[role="radio"], [role="button"], button, label') || target;
          clickEl.click();
        }
      })(${JSON.stringify(sexValue)})`).catch(() => {});
      await page.waitForTimeout(180);
      selState = await checkSelection();
    }

    await page.evaluate(`(() => {
      document.querySelectorAll('[data-fc-gender-target], [data-fc-gender-radio]').forEach(n => {
        n.removeAttribute('data-fc-gender-target');
        n.removeAttribute('data-fc-gender-radio');
      });
    })()`).catch(() => {});

    if (selState.verified || !selState.hasControl) {
      await page.waitForTimeout(180);
      return true;
    }
    return false;
  }

  // 2. Desktop Meta Account dropdown ("Select your gender")
  const dropdownOk = await selectMetaDropdown(page, {
    triggerLabels: ['select your gender', 'gender'],
    optionTokens: [wantedLabel],
    nativeSelector: 'select[name="preferred_pronoun"]',
    nativeValueCandidates: []
  });
  return !!dropdownOk;
}

async function selectFemaleGender(page) {
  return selectGender(page, 'female');
}

async function locateInputByMeta(page, { tag, preferredSelectors = [], metaKeywords = [], excludeTags = [], allowPassword = false }) {
  return page.evaluate(`((tag, prefSels, keywords, exclTags, allowPass) => {
    function isVisible(el) {
      if (!el || el.closest('[aria-hidden="true"], [hidden]')) return false;
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image'].includes(t)) return false;
      if (!allowPass && t === 'password') return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 20 || r.height <= 14) return false;
      if (r.right <= 0 || r.left >= window.innerWidth) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
    }

    function metaText(el) {
      const parts = [];
      if (el.name) parts.push(el.name);
      if (el.id) parts.push(el.id);
      if (el.placeholder) parts.push(el.placeholder);
      const aria = el.getAttribute('aria-label');
      if (aria) parts.push(aria);
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        for (const id of labelledBy.split(/\\s+/)) {
          const ref = document.getElementById(id);
          if (ref && ref.innerText) parts.push(ref.innerText);
        }
      }
      if (el.labels && el.labels.length) {
        for (const lbl of el.labels) {
          if (lbl.innerText) parts.push(lbl.innerText);
        }
      }
      let cur = el.parentElement;
      for (let i = 0; i < 3 && cur; i++) {
        const txt = (cur.innerText || '').trim();
        if (txt && txt.length <= 80) parts.push(txt);
        cur = cur.parentElement;
      }
      return parts.join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
    }

    for (const sel of prefSels) {
      const el = document.querySelector(sel);
      if (isVisible(el)) {
        el.setAttribute('data-fc-target', tag);
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { found: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }

    const inputs = Array.from(document.querySelectorAll('input')).filter(el => {
      if (!isVisible(el)) return false;
      const existingTag = el.getAttribute('data-fc-target');
      if (existingTag && exclTags.includes(existingTag)) return false;
      return true;
    });

    for (const el of inputs) {
      const m = metaText(el);
      if (keywords.some(k => m.includes(k))) {
        el.setAttribute('data-fc-target', tag);
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { found: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }

    if (allowPass) {
      const pw = inputs.find(el => (el.getAttribute('type') || '').toLowerCase() === 'password');
      if (pw) {
        pw.setAttribute('data-fc-target', tag);
        pw.scrollIntoView({ block: 'center' });
        const r = pw.getBoundingClientRect();
        return { found: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }

    return { found: false };
  })(${JSON.stringify(tag)}, ${JSON.stringify(preferredSelectors)}, ${JSON.stringify(metaKeywords)}, ${JSON.stringify(excludeTags)}, ${Boolean(allowPassword)})`).catch(() => ({ found: false }));
}

async function clickButtonByTexts(page, exactTexts = [], partialTexts = []) {
  const rect = await page.evaluate(`((exactList, partialList) => {
    const onRegPath = /\\/reg(\\/|\\?|$)|\\/r\\.php/i.test(location.pathname || '');
    const els = Array.from(document.querySelectorAll('a[data-testid="open-registration-form-button"], a[href*="/r.php"], a[href*="/reg"], button[name="websubmit"], button[type="submit"], [role="button"], button, input[type="submit"], input[type="button"], a[role="button"]'));
    const isClippedByAncestor = (el) => {
      let anc = el.parentElement;
      while (anc && anc !== document.body && anc !== document.documentElement) {
        const ast = getComputedStyle(anc);
        if (ast.display === 'none' || ast.visibility === 'hidden' || Number(ast.opacity) === 0) return true;
        if (ast.overflow === 'hidden' || ast.overflowX === 'hidden' || ast.overflowY === 'hidden' || ast.overflow === 'clip') {
          const ar = anc.getBoundingClientRect();
          if (ar.width <= 2 || ar.height <= 2 || ar.right <= 2 || ar.left >= window.innerWidth - 2) return true;
        }
        anc = anc.parentElement;
      }
      return false;
    };
    const matches = [];
    for (const el of els) {
      if (!el.offsetWidth || !el.offsetHeight || el.closest('[aria-hidden="true"], [hidden]')) continue;
      if (el.matches(':disabled') || el.closest('[aria-disabled="true"]')) continue;
      // Never click footer <a href="/reg/">Sign up</a> self-links when already on the /reg/ signup page
      if (onRegPath && el.tagName === 'A' && !el.matches('[role="button"], [data-testid="open-registration-form-button"]')) {
        const href = (el.getAttribute('href') || '').toLowerCase();
        if (/\\/reg(\\/|\\?|$)|\\/r\\.php/.test(href)) continue;
      }
      const r = el.getBoundingClientRect();
      if (r.width < 30 || r.height < 18) continue;
      if (r.right <= 2 || r.left >= window.innerWidth - 2) continue;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
      if (isClippedByAncestor(el)) continue;
      const txt = (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      if (!txt) continue;
      const exactIdx = exactList.indexOf(txt);
      const isExact = exactIdx !== -1;
      const partialIdx = isExact ? -1 : partialList.findIndex(p => txt.includes(p));
      const isPartial = partialIdx !== -1;
      if (isExact || isPartial) {
        const isActionBtn = el.matches('button, input[type="submit"], input[type="button"], [role="button"], a[data-testid="open-registration-form-button"]') ? 0 : 1;
        const inVertView = (r.bottom > 0 && r.top < window.innerHeight) ? 0 : 1;
        matches.push({
          el,
          isExact,
          rankIdx: isExact ? exactIdx : partialIdx,
          isActionBtn,
          inVertView,
          area: r.width * r.height
        });
      }
    }
    if (!matches.length) return null;
    matches.sort((a, b) =>
      (a.isExact !== b.isExact ? (a.isExact ? -1 : 1) : 0) ||
      (a.isActionBtn - b.isActionBtn) ||
      (a.rankIdx - b.rankIdx) ||
      (a.inVertView - b.inVertView) ||
      (a.area - b.area)
    );
    for (const m of matches) {
      const target = m.el;
      target.scrollIntoView({ block: 'center', inline: 'center' });
      const r = target.getBoundingClientRect();
      const cx = Math.max(4, Math.min(window.innerWidth - 4, r.left + r.width / 2));
      const visTop = Math.max(0, r.top);
      const visBottom = Math.min(window.innerHeight, r.bottom);
      const cy = visBottom > visTop ? (visTop + (visBottom - visTop) / 2) : (r.top + r.height / 2);
      if (r.right > 2 && r.left < window.innerWidth - 2 && visBottom > visTop && r.width >= 20 && r.height >= 16) {
        target.setAttribute('data-fc-btn-target', '1');
        return { x: cx, y: cy, text: (target.innerText || target.textContent || target.value || '').trim() };
      }
    }
    return null;
  })(${JSON.stringify(exactTexts)}, ${JSON.stringify(partialTexts)})`).catch(() => null);

  if (!rect || rect.x <= 0) return null;
  if (typeof page.mouseMove === 'function') {
    await page.mouseMove(rect.x, rect.y);
    await page.waitForTimeout(100);
  }
  await page.mouseClick(rect.x, rect.y);
  await page.evaluate(`(() => {
    const el = document.querySelector('[data-fc-btn-target="1"]');
    if (el) el.removeAttribute('data-fc-btn-target');
  })()`).catch(() => {});
  return rect.text || 'Button';
}

async function verifyCreatedSessionOnHomepage(page, log) {
  log('🔄 Verifying via facebook.com whether the account was actually created despite the notice...');
  await page.waitForTimeout(700);
  await page.goto('https://www.facebook.com/', { waitUntil: 'commit', timeout: 14000 }).catch(() => {});
  await page.waitForTimeout(1200);

  const checkDeadline = Date.now() + 10000;
  let attempts = 0;
  let cleanHits = 0;
  while (Date.now() < checkDeadline) {
    attempts++;
    const { uid } = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '' }));
    const cur = await page.evaluate(() => ({
      url: location.href,
      lower: (document.body?.innerText || '').toLowerCase()
    }), 3500).catch(() => ({ url: '', lower: '' }));

    if (isCheckpointState(cur.url, cur.lower)) {
      return { status: 'checkpoint', uid: uid || '' };
    }
    const isSaveDevice = /\/login\/save-device/i.test(cur.url);
    const stillRejected = !isSaveDevice && /confirmemail|\/confirm_?code|\/verify|\/caa\/reg\/confirmation|\/confirmation|\/reg(\/|\?|$)|\/r\.php|\/login(\/|\?|\.php|$)/i.test(cur.url);
    if (uid && /^\d+$/.test(uid) && cur.url.includes('facebook.com') && !isSaveDevice && !stillRejected) {
      cleanHits++;
      if (cleanHits >= 2) {
        return { status: 'created', uid };
      }
    } else {
      cleanHits = 0;
    }
    if (attempts >= 3 && stillRejected && cur.lower.includes('enter the confirmation code')) {
      return { status: 'rejected', uid: '' };
    }
    await page.waitForTimeout(1000);
  }
  return { status: 'rejected', uid: '' };
}

async function locateOtpInput(page) {
  const otpInput = await locateInputByMeta(page, {
    tag: 'otp',
    preferredSelectors: ['input[name="code"]', 'input[id="code_in_cliff"]', 'input[name="c"]', 'input[autocomplete="one-time-code"]'],
    metaKeywords: ['confirmation code', 'enter code', 'enter the code', 'code', 'otp', 'fb-'],
    excludeTags: ['first', 'last', 'phone', 'password'],
    allowPassword: false
  });
  if (otpInput && otpInput.found) return true;
  return page.evaluate(`(() => {
    const inputs = Array.from(document.querySelectorAll('input')).filter(el => {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'password', 'search'].includes(t)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 18 && el.offsetParent !== null;
    });
    if (inputs.length === 1) {
      inputs[0].setAttribute('data-fc-target', 'otp');
      return true;
    }
    return false;
  })()`).catch(() => false);
}

async function clickResendCodeOnce(page, log, attemptLabel = '', { preferWhatsApp = false } = {}) {
  const smsFirstTexts = [
    'resend code to sms',
    'send code via sms',
    'send sms again',
    'resend sms',
    'resend code',
    'send code again',
    're-send code',
    'resend confirmation code',
    'send confirmation code again',
    'resend'
  ];
  const whatsappFirstTexts = [
    'send code via whatsapp',
    'resend code to whatsapp',
    'resend code via whatsapp',
    'send code to whatsapp',
    'resend via whatsapp',
    'send code by whatsapp',
    'send by whatsapp',
    'send via whatsapp',
    'get code on whatsapp',
    'whatsapp',
    ...smsFirstTexts
  ];
  const primaryTexts = preferWhatsApp ? whatsappFirstTexts : smsFirstTexts;
  const secondaryTexts = [
    "i didn't receive the code",
    "i didn't receive a code",
    "didn't receive the code",
    "didn't receive a code",
    "i didn't get the code",
    "i didn't get a code",
    'send new code',
    'request another code'
  ];
  const clickMatch = async (targets, insideDialogOnly = false, skipWhatsapp = false, includeRadios = false) => {
    const rect = await page.evaluate(`((targetList, dialogOnly, skipWa, withRadios) => {
      const dlg = document.querySelector('[role="dialog"]');
      if (dialogOnly && !dlg) return null;
      const root = dialogOnly ? dlg : document;
      const sel = (dialogOnly || withRadios)
        ? 'button, [role="button"], a, input[type="submit"], input[type="button"], span[role="link"], [role="radio"], label'
        : 'button, [role="button"], a, input[type="submit"], input[type="button"], span[role="link"]';
      const els = Array.from(root.querySelectorAll(sel));
      const matches = [];
      for (const el of els) {
        if (!el.offsetWidth || !el.offsetHeight || el.closest('[aria-hidden="true"], [hidden]')) continue;
        if (el.matches(':disabled') || el.closest('[aria-disabled="true"]')) continue;
        const href = (el.getAttribute('href') || '').toLowerCase();
        if (href.startsWith('mailto:') || href.startsWith('tel:') || href.includes('/help')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 18 || r.height < 14 || r.right <= 0 || r.left >= window.innerWidth) continue;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
        const txt = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        if (!txt || txt.length > 90) continue;
        if (skipWa && txt.includes('whatsapp')) continue;
        const exactIdx = targetList.indexOf(txt);
        const partialIdx = exactIdx !== -1 ? -1 : targetList.findIndex(p => txt.includes(p));
        if (exactIdx !== -1 || partialIdx !== -1) {
          matches.push({
            el,
            exactRank: exactIdx !== -1 ? 0 : 1,
            listIdx: exactIdx !== -1 ? exactIdx : partialIdx,
            area: r.width * r.height,
            isRadio: el.matches('[role="radio"], label') || !!el.querySelector('input[type="radio"], [role="radio"]')
          });
        }
      }
      if (!matches.length) return null;
      matches.sort((a, b) => (a.exactRank - b.exactRank) || (a.listIdx - b.listIdx) || (a.area - b.area));
      const chosen = matches[0].el;
      chosen.scrollIntoView({ block: 'center' });
      const r = chosen.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (chosen.innerText || chosen.value || '').trim(), isRadio: matches[0].isRadio, inDialog: !!dlg };
    })(${JSON.stringify(targets)}, ${Boolean(insideDialogOnly)}, ${Boolean(skipWhatsapp)}, ${Boolean(includeRadios)})`).catch(() => null);
    if (!rect || rect.x <= 0) return null;
    if (typeof page.mouseMove === 'function') {
      await page.mouseMove(rect.x, rect.y);
      await page.waitForTimeout(100);
    }
    await page.mouseClick(rect.x, rect.y);
    return rect;
  };

  const skipWa = !preferWhatsApp;
  let clickedObj = await clickMatch(primaryTexts, false, skipWa);
  let clicked = clickedObj ? (clickedObj.text || 'Resend') : null;
  if (!clicked) {
    const secObj = await clickMatch(secondaryTexts, false, false);
    if (secObj) {
      clicked = secObj.text || 'Resend';
      let confirmModalObj = null;
      for (let waitTry = 0; waitTry < 7 && !confirmModalObj; waitTry++) {
        await page.waitForTimeout(450);
        confirmModalObj = await clickMatch(primaryTexts, true, skipWa, true)
          || await clickMatch(primaryTexts, false, skipWa, true)
          || await clickMatch([...primaryTexts, 'send', 'ok', 'yes'], true, skipWa, true);
      }
      if (confirmModalObj) {
        clicked = `${clicked} → ${confirmModalObj.text || 'Resend'}`;
        if (confirmModalObj.isRadio) {
          await page.waitForTimeout(300);
          const dlgSubmit = await clickMatch(['continue', 'send', 'resend', 'ok', 'next'], !!confirmModalObj.inDialog, false, false)
            || await clickMatch(['continue', 'send', 'resend', 'ok', 'next'], false, false, false);
          if (dlgSubmit) clicked = `${clicked} → ${dlgSubmit.text || 'Continue'}`;
        }
      }
    }
  }
  const tag = attemptLabel ? ` (${attemptLabel})` : '';
  if (clicked) {
    log(`🔁 Resend code${tag}: clicked "${clicked}"`);
  } else {
    log(`⚠️ Resend code${tag}: resend button/link not found on OTP screen — continuing...`);
  }
  return clicked;
}

async function waitAndFillOtp(page, job, log) {
  let deadline = Date.now() + 180000;
  let waitedLogged = false;
  let captchaLogged = false;
  let captchaStreak = 0;
  let formErrorStreak = 0;
  let stuckOnRegStreak = 0;
  let formErrorLogged = '';
  let regRetryUsed = false;
  let lastMobileConsentAt = 0;
  let mobileConsentClicks = 0;
  let lastWhatsappClickAt = 0;
  let errorPageRetries = 0;
  let errorPageStreak = 0;
  let loggedInBypassStreak = 0;
  let limitedResendReloadDone = !(job?.enableResendCode === true);

  while (Date.now() < deadline) {
    deadline += await waitIfPaused(job, job?.preOtpSignal);
    if (job.controller.signal.aborted) {
      throw new Error('Cancelled by user');
    }
    if (job.preOtpSignal?.aborted) {
      throw new Error('AUTO_PAUSE_IP_CLOSE');
    }

    const dismissedCookie = await dismissCookieBanner(page, log);
    if (dismissedCookie) {
      stuckOnRegStreak = 0;
      formErrorStreak = 0;
      continue;
    }

    const screenState = await page.evaluate(`(() => {
      const url = location.href;
      const pathOnly = location.pathname || '';
      const bodyText = (document.body?.innerText || '').trim();
      const lower = bodyText.toLowerCase();
      const hasFirst = !!document.querySelector('[data-fc-target="first"]');
      const hasPass = !!document.querySelector('[data-fc-target="password"]');
      const hasOtpField = !!document.querySelector('input[name="code"], input[id="code_in_cliff"], input[autocomplete="one-time-code"]');
      const hasOtpWords =
        lower.includes('confirmation code') ||
        lower.includes('enter the code') ||
        lower.includes('enter code') ||
        lower.includes('we sent a code') ||
        lower.includes('enter the 5-digit') ||
        lower.includes('enter the 6-digit') ||
        (lower.includes('fb-') && (lower.includes('code') || lower.includes('confirm'))) ||
        lower.includes('check your sms');

      const isHomeFeed = !hasOtpField && (
        (lower.includes("what's on your mind") && lower.includes('create story')) ||
        (/\\/\\/(m|www|web)\\.facebook\\.com\\/?(?:home\\.php)?(?:\\?|$)/i.test(url) && lower.includes("what's on your mind"))
      );

      const isCaptcha =
        lower.includes("confirm you're human") ||
        lower.includes('security check') ||
        lower.includes('captcha') ||
        lower.includes('choose all images') ||
        lower.includes('we suspended your account') ||
        lower.includes('your account has been suspended') ||
        lower.includes('your account has been disabled') ||
        lower.includes("help us confirm it's you") ||
        (/\\/checkpoint(\\/|\\?|$)/i.test(pathOnly) && !hasOtpField && !hasOtpWords);

      const isIpBlockNotice = !isCaptcha && (
        lower.includes('temporarily blocked') ||
        lower.includes('misusing this feature') ||
        lower.includes('going too fast') ||
        lower.includes('significantly slow down') ||
        lower.includes('engaging in behaviour that may be considered annoying')
      );
      const isFeatureLimit = !isCaptcha && (
        isIpBlockNotice ||
        lower.includes('we limit how often you can') ||
        lower.includes("you can't use this feature") ||
        lower.includes('protect the community from spam')
      );

      const isSaveDevice = !isCaptcha && !isFeatureLimit && (
        /\\/login\\/save-device/i.test(pathOnly) ||
        lower.includes('log in with one tap') ||
        lower.includes('save your password now') ||
        lower.includes('save your login info')
      );

      const isNuxSkip = !isCaptcha && !isFeatureLimit && !isSaveDevice && !isHomeFeed && (
        lower.includes('add a profile picture') ||
        lower.includes('turn on notifications') ||
        lower.includes('find your friends') ||
        lower.includes('upload your contacts')
      );

      const isConfirmScreen =
        !isCaptcha && !isSaveDevice && !isFeatureLimit && !isNuxSkip && !isHomeFeed && (
          /confirm|code|checkpoint|verify/i.test(pathOnly) ||
          hasOtpWords ||
          hasOtpField
        );

      const isOnRegForm = !isConfirmScreen && !isSaveDevice && !isFeatureLimit && !isNuxSkip && (/\\/reg(\\/|\\?|$)|\\/r\\.php|\\/ig\\/login_vi/i.test(pathOnly) || (hasFirst && hasPass));
      const hasVisibleBusy = Array.from(document.querySelectorAll('[role="progressbar"], [aria-busy="true"]')).some(el => {
        if (!el || el.getAttribute('aria-hidden') === 'true') return false;
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        return r.width > 4 && r.height > 4 && st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
      });

      let formError = '';
      if (isOnRegForm) {
        const errRe = /an error occurred(?: during your registration)?|error occurred during your registration|something went wrong.*try again|title or symbol in your name|name policies|recently used to verify|try a different number|different account|already in use|already registered|already an account|associated with an existing|please enter a valid mobile|enter a valid mobile|valid mobile number|enter a valid phone|valid phone number|invalid mobile|invalid phone|incorrect phone|incorrect number|password must|try another|cannot create|can't create an account|we couldn't create an account|couldn't create an account|couldn't create your account|unable to create|create a new account later|too many attempts|please try again later/i;
        const candidates = [];
        const errNodes = Array.from(document.querySelectorAll('[role="alert"], [aria-live], [id*="error"], div[style*="color"], span, div, p'));
        for (const n of errNodes) {
          if (!n.offsetWidth && !n.offsetHeight) continue;
          const t = (n.innerText || '').replace(/\\s+/g, ' ').trim();
          if (t && t.length >= 12 && t.length <= 240 && errRe.test(t)) {
            candidates.push(t);
          }
        }
        if (candidates.length) {
          candidates.sort((a, b) => a.length - b.length);
          formError = candidates[0];
        } else if (!hasVisibleBusy) {
          const isRedCss = (col) => {
            if (!col) return false;
            const rgbMatch = /rgba?\\(\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)(?:\\s*[,/]\\s*([\\d.]+))?\\s*\\)/i.exec(col);
            if (rgbMatch) {
              const r = Number(rgbMatch[1]), g = Number(rgbMatch[2]), b = Number(rgbMatch[3]);
              const a = rgbMatch[4] === undefined ? 1 : Number(rgbMatch[4]);
              return a > 0.25 && r >= 135 && r > g * 1.65 && r > b * 1.65;
            }
            const srgbMatch = /color\\(srgb\\s+([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)(?:\\s*\\/\\s*([\\d.]+))?\\s*\\)/i.exec(col);
            if (srgbMatch) {
              const r = Number(srgbMatch[1]), g = Number(srgbMatch[2]), b = Number(srgbMatch[3]);
              const a = srgbMatch[4] === undefined ? 1 : Number(srgbMatch[4]);
              return a > 0.25 && r >= 0.52 && r > g * 1.65 && r > b * 1.65;
            }
            return false;
          };
          const describeInput = (inp) => {
            if (!inp) return 'Signup field';
            const tag = inp.getAttribute('data-fc-target');
            if (tag === 'phone') return 'Mobile number';
            if (tag === 'password') return 'Password';
            if (tag === 'first' || tag === 'last') return 'Name';
            const meta = [
              inp.getAttribute('aria-label') || '',
              inp.placeholder || '',
              inp.name || '',
              inp.type || '',
              inp.closest('label')?.innerText || ''
            ].join(' ').toLowerCase();
            if (inp.type === 'password' || meta.includes('password') || meta.includes('passwd')) return 'Password';
            if (meta.includes('mobile') || meta.includes('phone') || meta.includes('email') || inp.type === 'tel' || inp.type === 'email' || /^\\+?\\d{7,}/.test((inp.value || '').trim())) {
              return 'Mobile number';
            }
            if (meta.includes('first') || meta.includes('last') || meta.includes('surname')) return 'Name';
            return 'Signup field';
          };
          const hasRedValidation = (inp) => {
            if (!inp) return false;
            if (inp.getAttribute('aria-invalid') === 'true') return true;
            let cur = inp;
            for (let i = 0; i < 8 && cur && cur !== document.body; i++) {
              const st = getComputedStyle(cur);
              if (
                isRedCss(st.borderTopColor) ||
                isRedCss(st.borderBottomColor) ||
                isRedCss(st.borderLeftColor) ||
                isRedCss(st.borderRightColor) ||
                isRedCss(st.outlineColor) ||
                isRedCss(st.boxShadow)
              ) {
                return true;
              }
              cur = cur.parentElement;
            }
            // Walk up up to 4 container levels to catch floating label wrappers
            let box = inp.parentElement;
            for (let lvl = 0; lvl < 4 && box && box !== document.body; lvl++) {
              const lbls = box.querySelectorAll('label, span, div, p');
              for (const l of lbls) {
                if (!l.offsetWidth && !l.offsetHeight) continue;
                const lt = (l.innerText || '').trim();
                if (lt && lt.length <= 70 && isRedCss(getComputedStyle(l).color)) return true;
              }
              box = box.parentElement;
            }
            return false;
          };

          const visibleInputs = Array.from(document.querySelectorAll('input')).filter(el => {
            const t = (el.getAttribute('type') || 'text').toLowerCase();
            if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image'].includes(t)) return false;
            const r = el.getBoundingClientRect();
            return r.width > 20 && r.height > 12;
          });
          // Prioritize phone/password fields, then any other visible signup input
          visibleInputs.sort((a, b) => {
            const score = (el) => {
              const d = describeInput(el);
              if (d === 'Mobile number') return 0;
              if (d === 'Password') return 1;
              return 2;
            };
            return score(a) - score(b);
          });
          for (const inp of visibleInputs) {
            if (hasRedValidation(inp)) {
              const label = describeInput(inp);
              formError = label + ' highlighted red / rejected by Facebook signup form.';
              break;
            }
          }
          // Fallback: scan visible red labels directly (even if input wrapper structure changed)
          if (!formError) {
            const redLabels = Array.from(document.querySelectorAll('label, span, div'));
            for (const l of redLabels) {
              if (!l.offsetWidth || !l.offsetHeight) continue;
              const lt = (l.innerText || '').replace(/\\s+/g, ' ').trim();
              if (!lt || lt.length > 60) continue;
              if (/^(mobile number|mobile number or email|email address|password|new password|first name|last name|surname|birthday|gender)/i.test(lt) && isRedCss(getComputedStyle(l).color)) {
                const label = /password/i.test(lt) ? 'Password' : (/mobile|phone|email/i.test(lt) ? 'Mobile number' : 'Signup field');
                formError = label + ' highlighted red / rejected by Facebook signup form.';
                break;
              }
            }
          }
        }
      }

      const submitBtnIdle = isOnRegForm && !hasVisibleBusy && Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]')).some(el => {
        if (!el.offsetWidth || !el.offsetHeight) return false;
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
        const txt = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().toLowerCase();
        return txt === 'submit' || txt === 'sign up';
      });

      const bodyLowerAll = (document.body?.innerText || '').toLowerCase();
      const isErrorPage = !isCaptcha && !isFeatureLimit && (
        /\\/error(\\/|\\?|$)|error\\.php/i.test(pathOnly) ||
        (bodyLowerAll.includes('sorry, something went wrong') && (bodyLowerAll.includes('try again') || !hasFirst))
      );
      const isWhatsAppDeliveryPrompt = !isCaptcha && !hasOtpField && !isErrorPage && !isSaveDevice && !isFeatureLimit && !isNuxSkip && (
        bodyLowerAll.includes('send code via whatsapp') ||
        (bodyLowerAll.includes('confirm your mobile number') && bodyLowerAll.includes('whatsapp')) ||
        (bodyLowerAll.includes('choose how you want to confirm') && bodyLowerAll.includes('whatsapp'))
      );
      const hasMobileConsentPrompt = !isConfirmScreen && !isCaptcha && !formError && !isWhatsAppDeliveryPrompt && !isErrorPage && !isSaveDevice && !isFeatureLimit && !isNuxSkip && (
        bodyLowerAll.includes("agree to facebook's terms") ||
        bodyLowerAll.includes('terms and privacy policy')
      );

      return { url, lower: lower.slice(0, 4000), bodyLen: bodyText.length, isHomeFeed, isConfirmScreen, isCaptcha, formError, isOnRegForm, hasVisibleBusy, submitBtnIdle, hasMobileConsentPrompt, isWhatsAppDeliveryPrompt, isErrorPage, isSaveDevice, isFeatureLimit, isIpBlockNotice, isNuxSkip };
    })()`).catch(() => ({ url: '', lower: '', bodyLen: 0, isHomeFeed: false, isConfirmScreen: false, isCaptcha: false, formError: '', isOnRegForm: false, hasVisibleBusy: false, submitBtnIdle: false, hasMobileConsentPrompt: false, isWhatsAppDeliveryPrompt: false, isErrorPage: false, isSaveDevice: false, isFeatureLimit: false, isIpBlockNotice: false, isNuxSkip: false }));

    if (screenState.isSaveDevice) {
      job.markPostSignup?.();
      loggedInBypassStreak = 0;
      await dismissSaveDeviceWithNotNow(page, log);
      stuckOnRegStreak = 0;
      formErrorStreak = 0;
      continue;
    }

    if (screenState.isNuxSkip) {
      job.markPostSignup?.();
      loggedInBypassStreak = 0;
      await dismissOnboardingNux(page, log);
      await page.waitForTimeout(900);
      const postNux = await page.evaluate(() => ({
        url: location.href,
        lower: (document.body?.innerText || '').toLowerCase()
      }), 3000).catch(() => ({ url: '', lower: '' }));
      if (isCheckpointState(postNux.url, postNux.lower)) {
        job.failStage = 'Checkpoint';
        job.failReason = 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").';
        job.hitCheckpoint = true;
        log('⛔ Checkpoint detected right after onboarding screen!');
        return false;
      }
      stuckOnRegStreak = 0;
      formErrorStreak = 0;
      continue;
    }

    if (screenState.isFeatureLimit) {
      if (screenState.isIpBlockNotice) {
        job.failStage = 'Signup Form';
        job.failReason = 'You\'re Temporarily Blocked ("It looks like you were misusing this feature by going too fast.").';
        job.hitFormError = true;
        job.hitRateLimit = true;
        log(`🚨 [IP Block] ${job.failReason}`);
        return false;
      }
      if (job.allowFreshBrowserRetry || job.autoPauseDirectNet) {
        job.failStage = 'Signup Form';
        job.failReason = 'Rate limited ("We limit how often you can post, comment or do other things...").';
        job.hitFormError = true;
        job.hitRateLimit = true;
        log(`⚠️ [Rate Limit] ${job.failReason}`);
        return false;
      }
      const flRes = await handleFeatureLimitScreen(page, log);
      if (flRes === 'dismissed' && job.canRetryFeatureLimit) {
        job.hitFeatureLimitRetry = true;
        return false;
      }
      job.failStage = 'Signup Form';
      job.failReason = 'Rate limited ("We limit how often you can post, comment or do other things...") after OK retry.';
      job.hitFormError = true;
      job.hitRateLimit = true;
      log(`⛔ [Failed Number / Rate Limit] ${job.failReason}`);
      return false;
    }

    if (screenState.isErrorPage) {
      errorPageStreak++;
      if (errorPageRetries < 1) {
        errorPageRetries++;
        log('⚠️ Facebook showed error page ("Sorry, something went wrong.") — clicking "Try Again" once...');
        const retryLink = await clickButtonByTexts(page, ['try again'], ['try again']);
        if (!retryLink) {
          await page.evaluate(`(() => {
            for (const el of document.querySelectorAll('a, button, [role="button"]')) {
              if ((el.innerText || '').trim().toLowerCase() === 'try again') { el.click(); return true; }
            }
            return false;
          })()`).catch(() => {});
        }
        await page.waitForTimeout(2500);
        continue;
      }
      if (errorPageStreak >= 2) {
        const preCheck = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '' }));
        if (preCheck.uid || job.otpSubmitted) {
          const verified = await verifyCreatedSessionOnHomepage(page, log);
          if (verified.status === 'created') {
            log(`✅ Confirmed: ID WAS created despite /error page (UID: ${verified.uid})! Continuing...`);
            return true;
          }
          if (verified.status === 'checkpoint') {
            job.failStage = 'Checkpoint';
            job.failReason = 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").';
            job.hitCheckpoint = true;
            return false;
          }
        }
        job.failStage = 'Signup Error';
        job.failReason = 'Facebook returned error page ("Sorry, something went wrong." on /error).';
        job.hitFormError = true;
        job.hitRateLimit = true;
        log(`⛔ [Signup Error] ${job.failReason}`);
        return false;
      }
      await page.waitForTimeout(1000);
      continue;
    }
    errorPageStreak = 0;

    if (screenState.isWhatsAppDeliveryPrompt && Date.now() - lastWhatsappClickAt > 2500) {
      job.markPostSignup?.();
      const waTarget = await page.evaluate(`(() => {
        const isVis = (el) => {
          if (!el || el.closest('[aria-hidden="true"], [hidden]')) return false;
          const r = el.getBoundingClientRect();
          return r.width > 40 && r.height > 20 && r.right > 0 && r.left < window.innerWidth;
        };
        const candidates = [];
        for (const el of document.querySelectorAll('[role="radio"], label, [role="button"], div')) {
          if (!isVis(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.height > 120) continue;
          const txt = (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          if (txt.includes('send code via whatsapp') || txt === 'whatsapp') {
            const isRole = el.matches('[role="radio"], label') || !!el.querySelector('input[type="radio"], [role="radio"]');
            candidates.push({ el, isRole, area: r.width * r.height });
          }
        }
        if (!candidates.length) return null;
        candidates.sort((a, b) => (a.isRole !== b.isRole ? (a.isRole ? -1 : 1) : b.area - a.area));
        const chosen = candidates[0].el;
        const radioInp = chosen.querySelector('input[type="radio"]');
        const alreadyChecked = (radioInp && radioInp.checked) ||
          chosen.getAttribute('aria-checked') === 'true' ||
          !!chosen.querySelector('[aria-checked="true"]');
        if (alreadyChecked) return { selected: true, clicked: false };
        chosen.setAttribute('data-fc-wa-target', '1');
        chosen.scrollIntoView({ block: 'center' });
        const r = chosen.getBoundingClientRect();
        return { selected: false, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`).catch(() => null);

      if (waTarget && !waTarget.selected && waTarget.x > 0) {
        if (typeof page.mouseMove === 'function') await page.mouseMove(waTarget.x, waTarget.y);
        await page.waitForTimeout(120);
        await page.mouseClick(waTarget.x, waTarget.y);
        await page.evaluate(`(() => {
          const t = document.querySelector('[data-fc-wa-target="1"]');
          if (t) {
            const inp = t.querySelector('input[type="radio"]');
            if (inp && !inp.checked) inp.click();
            t.removeAttribute('data-fc-wa-target');
          }
        })()`).catch(() => {});
        await page.waitForTimeout(350);
      }

      const contBtn = await clickButtonByTexts(page, ['continue', 'send code', 'next'], ['continue', 'next']);
      if (contBtn) {
        lastWhatsappClickAt = Date.now();
        log(`💬 Selected "Send code via WhatsApp" & clicked "${contBtn}" — waiting for OTP input...`);
        await page.waitForTimeout(1600);
        continue;
      }
    }

    if (screenState.hasMobileConsentPrompt && !screenState.hasVisibleBusy && Date.now() - lastMobileConsentAt > 5000) {
      if (mobileConsentClicks >= 3) {
        job.failStage = 'Signup Form';
        job.failReason = 'Stuck on "Agree to Facebook\'s terms" after clicking "I agree" repeatedly.';
        job.hitFormError = true;
        job.hitRateLimit = true;
        log(`⛔ [Signup Form] ${job.failReason}`);
        return false;
      }
      const consentBtn = await clickButtonByTexts(page, ['i agree', 'agree', 'sign up', 'not now'], ['i agree']);
      if (consentBtn) {
        mobileConsentClicks++;
        lastMobileConsentAt = Date.now();
        log(`Mobile consent step: clicked "${consentBtn}" (${mobileConsentClicks}/3)...`);
        await page.waitForTimeout(3500);
        continue;
      }
    }

    if (screenState.formError) {
      formErrorStreak++;
      stuckOnRegStreak = 0;
      const isTransientRegErr =
        /an error occurred|during your registration|something went wrong/i.test(screenState.formError) &&
        !/recently used|already in use|already registered|already an account|associated|highlighted red|invalid mobile|invalid phone|password must|couldn't create/i.test(screenState.formError);

      if (isTransientRegErr && !regRetryUsed && formErrorStreak >= 2) {
        regRetryUsed = true;
        formErrorStreak = 0;
        formErrorLogged = '';
        log(`🔄 Facebook showed "${screenState.formError}" — retrying Submit 1 more time...`);
        await page.waitForTimeout(900);
        const retriedBtn = await clickButtonByTexts(page, ['submit', 'sign up', 'create account', 'next', 'continue'], ['sign up', 'create account', 'submit']);
        if (retriedBtn) {
          log(`Clicked "${retriedBtn}" again — waiting to see if registration succeeds...`);
          await page.waitForTimeout(3000);
          continue;
        }
      }

      if (screenState.formError !== formErrorLogged) {
        formErrorLogged = screenState.formError;
        const isNumberErr = /phone|mobile|number|recently used|different account|already in use|already registered|already an account|associated/i.test(formErrorLogged);
        job.failStage = isNumberErr ? 'Number Rejected' : 'Signup Form';
        job.failReason = formErrorLogged;
        log(`⛔ ${job.failStage}: ${formErrorLogged}`);
      }
      const isHardRejectNow = /highlighted red|valid (phone|mobile)|invalid (phone|mobile)|please enter a valid|recently used|different account|already in use|already registered|already an account|associated with/i.test(formErrorLogged);
      const isCreateRejectedToast = /couldn't create|unable to create|can't create/i.test(formErrorLogged);
      if (formErrorStreak >= (isHardRejectNow ? 1 : (isCreateRejectedToast ? 2 : 4))) {
        job.hitFormError = true;
        if (!/phone|mobile|number|recently used|different account|already in use|already registered|already an account|associated|name policies|password must/i.test(formErrorLogged)) {
          job.hitRateLimit = true;
        }
        return false;
      }
      await page.waitForTimeout(1000);
      continue;
    }
    formErrorStreak = 0;

    if (screenState.isOnRegForm && screenState.submitBtnIdle && !screenState.hasVisibleBusy) {
      stuckOnRegStreak++;
      if (stuckOnRegStreak >= 20) {
        job.failStage = 'Number Rejected';
        job.failReason = 'Signup form stayed stuck on /reg/ after Submit (silent rejection / validation failure).';
        job.hitFormError = true;
        log(`⛔ [Number Rejected] ${job.failReason}`);
        return false;
      }
    } else {
      stuckOnRegStreak = 0;
    }

    if (screenState.isCaptcha) {
      captchaStreak++;
      if (!captchaLogged) {
        captchaLogged = true;
        job.failStage = 'Checkpoint';
        job.failReason = 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").';
        log('⛔ Facebook Checkpoint / Captcha detected — verifying before closing browser...');
      }
      if (captchaStreak >= 3) {
        const { uid: preOtpUid } = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '' }));
        if (!preOtpUid && !job.otpSubmitted) {
          job.failStage = 'Pre-OTP Checkpoint';
          job.failReason = 'IP blocked by Facebook security/captcha before OTP or account creation.';
          job.hitFormError = true;
          job.hitRateLimit = true;
          return false;
        }
        job.hitCheckpoint = true;
        return false;
      }
      await page.waitForTimeout(1000);
      continue;
    }
    captchaStreak = 0;

    if (screenState.isConfirmScreen) {
      job.markPostSignup?.();
      const foundOtp = await locateOtpInput(page);

      if (foundOtp) {
        const currentOtp = String(job.otp || '').trim();
        if (!currentOtp) {
          if (!waitedLogged) {
            waitedLogged = true;
            log('⏳ Verification screen reached! Enter your OTP in the app and click "⚡ Send" (or type directly in browser)...');
          }
        } else {
          if (!limitedResendReloadDone) {
            limitedResendReloadDone = true;
            log('⏳ Confirmation screen loaded — waiting 3s before 1st resend via WhatsApp...');
            await page.waitForTimeout(3000);
            if (job.controller.signal.aborted) throw new Error('Cancelled by user');

            await clickResendCodeOnce(page, log, '1/2 · WhatsApp', { preferWhatsApp: true });
            await page.waitForTimeout(1000);
            if (job.controller.signal.aborted) throw new Error('Cancelled by user');

            log('🔄 Reloading OTP confirmation page...');
            await page.evaluate('try { window.onbeforeunload = null; } catch {}').catch(() => {});
            await page.reload().catch(async () => {
              await page.evaluate('try { window.onbeforeunload = null; location.reload(); } catch {}').catch(() => {});
            });
            await page.waitForTimeout(3000);
            if (job.controller.signal.aborted) throw new Error('Cancelled by user');

            if (await dismissCookieBanner(page, log)) {
              await page.waitForTimeout(500);
            }

            await clickResendCodeOnce(page, log, '2/2 · SMS', { preferWhatsApp: false });
            await page.waitForTimeout(3000);
            if (job.controller.signal.aborted) throw new Error('Cancelled by user');

            if (await dismissCookieBanner(page, log)) {
              await page.waitForTimeout(500);
            }
            let relocated = await locateOtpInput(page);
            if (!relocated) {
              await page.waitForTimeout(1200);
              relocated = await locateOtpInput(page);
            }
          } else {
            log('⏳ Confirmation screen loaded — waiting 3s naturally before typing OTP...');
            await page.waitForTimeout(3000);
            if (job.controller.signal.aborted) throw new Error('Cancelled by user');

            // Re-check EU/Cookie dialog in case it appeared after confirmemail.php rendered
            const lateCookie = await dismissCookieBanner(page, log);
            if (lateCookie) {
              await page.waitForTimeout(600);
            }

            await locateOtpInput(page);
          }

          log(`Human-typing OTP verification code: "${currentOtp}"...`);
          await page.waitForTimeout(300);
          const otpOk = await fillNameFieldHuman(page, 'otp', currentOtp);
          if (otpOk) {
            job.otpSubmitted = true;
            await page.evaluate('try { document.activeElement && document.activeElement.blur && document.activeElement.blur(); } catch {}').catch(() => {});

            if (job.pauseAfterOtp && typeof job.pauseForOtpConfirm === 'function') {
              log(`⏸️ OTP "${currentOtp}" typed — auto-pausing before Continue (manual click or ▶️ Resume will continue)...`);
              job.pauseForOtpConfirm(currentOtp);
              await waitIfPaused(job);
              if (job.controller?.signal?.aborted || job.stopRequested) {
                throw new Error('Cancelled by user');
              }
              const preResumeState = await page.evaluate(`(() => {
                const u = location.href;
                const txt = (document.body?.innerText || '').toLowerCase();
                const stillOnConfirm = /confirmemail|\\/confirm_?code|\\/verify|\\/caa\\/reg\\/confirmation|\\/confirmation/i.test(u) ||
                  txt.includes('enter the confirmation code') ||
                  txt.includes('to confirm your account') ||
                  txt.includes('enter the 5-digit code') ||
                  txt.includes('enter the 6-digit code');
                return { u, stillOnConfirm };
              })()`).catch(() => ({ u: '', stillOnConfirm: true }));
              const stillOtpBox = await locateOtpInput(page).catch(() => false);
              if (!preResumeState.stillOnConfirm && !stillOtpBox && !/\/reg\/|\/r\.php/i.test(preResumeState.u)) {
                log('✅ OTP already submitted manually during pause — continuing verification & export...');
                await page.waitForTimeout(1200);
                return true;
              }
              log(`▶️ Resumed — clicking Continue/Next to confirm OTP "${currentOtp}"...`);
            } else {
              await page.waitForTimeout(2000);
            }

            const clickedBtn = await clickButtonByTexts(page, ['continue', 'confirm', 'submit', 'next'], ['continue', 'confirm', 'submit', 'next']);
            log(`✅ OTP "${currentOtp}" entered${clickedBtn ? ` & clicked "${clickedBtn}"` : ''}! Waiting for Facebook confirmation to finish...`);

            // Wait until Facebook finishes verifying the OTP and redirects off confirmemail/code screen
            let confirmDeadline = Date.now() + 32000;
            let confirmed = false;
            let confirmWaitTicks = 0;
            while (Date.now() < confirmDeadline && !job.controller.signal.aborted) {
              confirmWaitTicks++;
              confirmDeadline += await waitIfPaused(job);
              await page.waitForTimeout(1000);
              await dismissCookieBanner(page, log);
              const postState = await page.evaluate(`(() => {
                const u = location.href;
                const txt = (document.body?.innerText || '').toLowerCase();
                const stillOnConfirm = /confirmemail|\\/confirm_?code|\\/verify|\\/caa\\/reg\\/confirmation|\\/confirmation/i.test(u) ||
                  txt.includes('enter the confirmation code') ||
                  txt.includes('to confirm your account') ||
                  txt.includes('enter the 5-digit code') ||
                  txt.includes('enter the 6-digit code');
                const numRejectedRe = /recently used to verify|try a different number|different account|already in use|already registered|already an account|associated with an existing|cannot create/i;
                let numberErrText = '';
                if (numRejectedRe.test(txt)) {
                  const nodes = Array.from(document.querySelectorAll('[role="alert"], [aria-live], [id*="error"], div[style*="color"], span, div, p'));
                  const hits = [];
                  for (const n of nodes) {
                    if (!n.offsetWidth && !n.offsetHeight) continue;
                    const t = (n.innerText || '').replace(/\\s+/g, ' ').trim();
                    if (t && t.length >= 12 && t.length <= 240 && numRejectedRe.test(t)) hits.push(t);
                  }
                  hits.sort((a, b) => a.length - b.length);
                  numberErrText = hits[0] || 'Phone number recently used to verify a different account.';
                }
                const hasOtpError =
                  txt.includes("doesn't match") ||
                  txt.includes('does not match') ||
                  txt.includes('is invalid') ||
                  txt.includes('has expired') ||
                  txt.includes('invalid code') ||
                  txt.includes('invalid confirmation code') ||
                  txt.includes('incorrect code') ||
                  txt.includes('incorrect confirmation code') ||
                  txt.includes('code is incorrect') ||
                  txt.includes('code is invalid') ||
                  txt.includes('code has expired') ||
                  txt.includes('wrong code') ||
                  txt.includes('wrong confirmation code') ||
                  txt.includes("isn't valid") ||
                  txt.includes('is not valid') ||
                  txt.includes('try again');
                return { u, stillOnConfirm, hasOtpError, numberErrText };
              })()`).catch(() => ({ u: '', stillOnConfirm: true, hasOtpError: false, numberErrText: '' }));

              if (postState.numberErrText || postState.hasOtpError) {
                const isNumReject = !!postState.numberErrText;
                if (isNumReject) {
                  log(`⚠️ Facebook showed "${postState.numberErrText}" on confirmemail — checking if account actually created...`);
                  const verified = await verifyCreatedSessionOnHomepage(page, log);
                  if (verified.status === 'created') {
                    log(`✅ Confirmed: ID WAS created (UID: ${verified.uid})! Continuing automatically...`);
                    return true;
                  }
                  if (verified.status === 'checkpoint') {
                    job.failStage = 'Checkpoint';
                    job.failReason = 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").';
                    job.hitCheckpoint = true;
                    return false;
                  }
                }
                job.failStage = isNumReject ? 'Number Rejected' : 'OTP Invalid / Expired';
                job.failReason = isNumReject
                  ? postState.numberErrText
                  : `OTP "${currentOtp}" is invalid, incorrect, or has expired.`;
                job.hitFormError = true;
                log(`⛔ Account was NOT created (${job.failReason}) — closing browser...`);
                return false;
              }

              // If Facebook shows "Account Confirmed" dialog with "OK", click OK to enter facebook.com
              const hasConfirmedDialog = await page.evaluate(`(() => {
                const txt = (document.body?.innerText || '').toLowerCase();
                return txt.includes('account confirmed') || txt.includes('successfully confirmed your account');
              })()`).catch(() => false);
              if (hasConfirmedDialog) {
                await clickButtonByTexts(page, ['ok', 'continue', 'done'], ['ok', 'continue']);
                await page.waitForTimeout(2500);
                confirmed = true;
                break;
              }

              if (!postState.stillOnConfirm && !/\/reg\/|\/r\.php/i.test(postState.u)) {
                confirmed = true;
                break;
              }

              if (postState.stillOnConfirm && (confirmWaitTicks === 4 || confirmWaitTicks === 8 || confirmWaitTicks === 12)) {
                const retryBtn = await clickButtonByTexts(page, ['next', 'continue', 'confirm', 'submit'], ['next', 'continue', 'confirm', 'submit']);
                if (!retryBtn) {
                  await page.evaluate(`(() => {
                    for (const el of document.querySelectorAll('button, [role="button"], input[type="submit"]')) {
                      if (!el.offsetWidth || !el.offsetHeight) continue;
                      const txt = (el.innerText || el.textContent || el.value || '').trim().toLowerCase();
                      if (txt === 'next' || txt === 'continue' || txt === 'confirm') {
                        el.scrollIntoView({ block: 'center' });
                        el.click();
                        return true;
                      }
                    }
                    return false;
                  })()`).catch(() => {});
                }
                log(`🔁 OTP screen still open — re-clicked "${retryBtn || 'Next'}" (${confirmWaitTicks}s)...`);
              }
            }

            if (confirmed) {
              await page.waitForTimeout(2000);
              log('✅ Account OTP confirmed on Facebook!');
              return true;
            }
            // If still on confirmation page, continue waiting in outer loop or return false cleanly
            if (!job.failReason) {
              job.failStage = 'OTP Verification';
              job.failReason = `OTP "${currentOtp}" submitted, but Facebook did not complete confirmation.`;
            }
            return false;
          }
        }
      }
    }

    const canCheckDirectLogin =
      !screenState.isFeatureLimit &&
      !screenState.isErrorPage &&
      !screenState.isWhatsAppDeliveryPrompt &&
      !screenState.hasMobileConsentPrompt &&
      !screenState.formError &&
      !screenState.isOnRegForm &&
      !screenState.isCaptcha &&
      !screenState.isConfirmScreen &&
      !screenState.hasVisibleBusy &&
      screenState.bodyLen >= 20 &&
      screenState.url.includes('facebook.com') &&
      !isCheckpointState(screenState.url, screenState.lower) &&
      !/\/reg(\/|\?|$)|\/r\.php|\/login(\/|\?|\.php|$)|confirmemail|\/confirm_?code|\/verify|\/caa\/reg\/confirmation|\/confirmation|\/error(\/|\?|$)|error\.php/i.test(screenState.url);

    if (canCheckDirectLogin) {
      const { uid } = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '' }));
      if (uid && /^\d+$/.test(uid)) {
        loggedInBypassStreak++;
        if (loggedInBypassStreak >= 3) {
          log(`✅ Account confirmed directly on Facebook (skipped OTP prompt, UID: ${uid}) — continuing...`);
          return true;
        }
      } else {
        loggedInBypassStreak = 0;
      }
    } else {
      loggedInBypassStreak = 0;
    }

    await page.waitForTimeout(1000);
  }

  if (!job.failReason) {
    job.failStage = 'OTP Verification';
    job.failReason = formErrorLogged
      ? `Signup/Form notice: ${formErrorLogged}`
      : (captchaLogged ? 'Stopped at Security / Captcha checkpoint.' : 'Timed out waiting for OTP screen or confirmation.');
  }
  log('⏳ Timed out waiting for OTP verification screen. Browser left OPEN for manual completion.');
  return false;
}

async function closeCreatorBrowser(page, connection, profileName) {
  try {
    await page?.session?.send?.('Page.handleJavaScriptDialog', { accept: true }, 2000).catch(() => {});
  } catch {}
  try {
    await page?.evaluate?.('window.onbeforeunload = null;', 1500).catch(() => {});
  } catch {}
  try {
    await connection?.browser?.session?.send?.('Browser.close', {}, 2500).catch(() => {});
  } catch {}
  await new Promise(r => setTimeout(r, 350));
  try { page?.session?.close?.(); } catch {}
  try { connection?.browser?.session?.close?.(); } catch {}
  if (profileName) {
    await Promise.race([
      stopProfile(profileName).catch(() => {}),
      new Promise(r => setTimeout(r, 8000))
    ]);
  }
}

const _bgDataDeleteQueue = [];
const _bgDataDeleteSet = new Set();
let _bgDataDeleteRunning = false;
let _lastUncreatedCleanupAt = 0;

function scheduleNextBgDataDelete(delayMs = 450) {
  const t = setTimeout(() => {
    void drainBgDataDeleteQueue();
  }, delayMs);
  t.unref?.();
}

async function drainBgDataDeleteQueue() {
  if (_bgDataDeleteRunning) return;
  _bgDataDeleteRunning = true;
  const dirPath = _bgDataDeleteQueue.shift();
  try {
    if (!dirPath) return;
    if (fs.existsSync(dirPath)) {
      await fs.promises.rm(dirPath, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 150
      }).catch(() => {});
    }
  } catch {
  } finally {
    if (dirPath) _bgDataDeleteSet.delete(dirPath);
    _bgDataDeleteRunning = false;
    if (_bgDataDeleteQueue.length > 0) {
      // Gentle pause between folders so UI, disk, and running browsers stay smooth even with hundreds queued
      scheduleNextBgDataDelete(450);
    }
  }
}

function enqueueBackgroundDataDelete(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  const resolved = path.resolve(dirPath);
  const dataRoot = path.resolve(storageRoot, 'data');
  // Safety guard: never delete outside storageRoot/data
  if (!resolved.startsWith(dataRoot + path.sep)) return false;
  if (_bgDataDeleteSet.has(resolved)) return false;
  if (!fs.existsSync(resolved)) return false;
  _bgDataDeleteSet.add(resolved);
  _bgDataDeleteQueue.push(resolved);
  if (!_bgDataDeleteRunning && _bgDataDeleteQueue.length === 1) {
    scheduleNextBgDataDelete(350);
  }
  return true;
}

async function deleteCreatorProfile(profileName, log = () => {}) {
  if (!profileName || typeof profileName !== 'string') return false;
  let removed = false;
  await stopProfile(profileName).catch(() => {});
  await new Promise(r => setTimeout(r, 250));

  const profileFile = path.join(storageRoot, 'profiles', profileName + '.json');
  try {
    if (fs.existsSync(profileFile)) {
      fs.unlinkSync(profileFile);
      removed = true;
    }
  } catch {}
  try { forgetUidCheck(profileName); } catch {}

  const dataDir = path.join(storageRoot, 'data', profileName);
  enqueueBackgroundDataDelete(dataDir);
  if (removed) {
    log(`🗑️ Removed uncreated profile "${profileName}" from Profiles list.`);
  }
  return removed;
}

function cleanupUncreatedCreatorProfiles({ force = false } = {}) {
  const now = Date.now();
  if (!force && now - _lastUncreatedCleanupAt < 60 * 1000) return [];
  _lastUncreatedCleanupAt = now;

  const profilesDir = path.join(storageRoot, 'profiles');
  if (!fs.existsSync(profilesDir)) return [];

  const runningSet = new Set(
    listSessions()
      .filter(s => s && s.state === 'running')
      .map(s => s.name)
  );
  const createdProfileNames = new Set();
  try {
    if (fs.existsSync(LOCAL_JSON)) {
      const list = JSON.parse(fs.readFileSync(LOCAL_JSON, 'utf8'));
      if (Array.isArray(list)) {
        for (const row of list) {
          if (row?.profileName && row?.uid) createdProfileNames.add(String(row.profileName));
        }
      }
    }
  } catch {}

  const removed = [];
  let files = [];
  try { files = fs.readdirSync(profilesDir).filter(f => f.startsWith('fb-create-') && f.endsWith('.json')); } catch { return []; }

  for (const file of files) {
    const name = file.slice(0, -5);
    if (activeCreatorProfiles.has(name) || runningSet.has(name) || createdProfileNames.has(name)) {
      continue;
    }
    const fullPath = path.join(profilesDir, file);
    try {
      const p = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      const hasUid = !!(p.uid && /^\d+$/.test(String(p.uid)));
      const hasCookieUid = /c_user=\d+/i.test(String(Array.isArray(p.importCookie) ? p.importCookie.join(';') : (p.importCookie || '')));
      const has2fa = !!p.twoFactorSecret;
      if (hasUid || hasCookieUid || has2fa) continue;

      fs.unlinkSync(fullPath);
      try { forgetUidCheck(name); } catch {}
      const dataDir = path.join(storageRoot, 'data', name);
      enqueueBackgroundDataDelete(dataDir);
      removed.push(name);
    } catch {}
  }
  return removed;
}

let _lastExpiredCleanupAt = 0;
let _autoDelete24hTimer = null;

function cleanupExpiredCreatorProfiles({ force = false, maxAgeMs = 24 * 60 * 60 * 1000 } = {}) {
  const enabled = loadAutoDelete24h();
  if (!force && !enabled) return { ok: true, skipped: true, enabled, deleted: [], orphansRemoved: 0 };

  const now = Date.now();
  if (!force && now - _lastExpiredCleanupAt < 5 * 60 * 1000) {
    return { ok: true, skipped: true, enabled, deleted: [], orphansRemoved: 0 };
  }
  _lastExpiredCleanupAt = now;

  const profilesDir = path.join(storageRoot, 'profiles');
  const dataRootDir = path.join(storageRoot, 'data');
  const runningSet = new Set(
    listSessions()
      .filter(s => s && ['running', 'starting', 'stopping'].includes(s.state))
      .map(s => s.name)
  );
  const hasSheetUrl = !!loadSheetUrl();
  const deleted = [];

  if (fs.existsSync(profilesDir)) {
    let files = [];
    try { files = fs.readdirSync(profilesDir).filter(f => (f.startsWith('fb-create-') || f.startsWith('fb-filter-')) && f.endsWith('.json')); } catch {}
    for (const file of files) {
      const name = file.slice(0, -5);
      if (activeCreatorProfiles.has(name) || runningSet.has(name)) continue;
      const fullPath = path.join(profilesDir, file);
      try {
        const st = fs.statSync(fullPath);
        const p = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const parsedCreated = Date.parse(p.createdAt);
        const createdMs = Number.isFinite(parsedCreated) ? parsedCreated : (st.birthtimeMs || st.mtimeMs || 0);
        if (!createdMs || (now - createdMs) < maxAgeMs) continue;

        // Protect pending Sheet sync under 48h when a Live Sheet URL is configured so credentials finish syncing first
        if (hasSheetUrl && p.sheetSync?.status === 'pending' && (now - createdMs) < 48 * 60 * 60 * 1000) {
          continue;
        }

        fs.unlinkSync(fullPath);
        try { forgetUidCheck(name); } catch {}
        const dataDir = path.join(dataRootDir, name);
        enqueueBackgroundDataDelete(dataDir);
        deleted.push(name);
      } catch {}
    }
  }

  let orphansRemoved = 0;
  if (fs.existsSync(dataRootDir)) {
    try {
      const existingProfs = new Set(
        fs.existsSync(profilesDir) ? fs.readdirSync(profilesDir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)) : []
      );
      for (const entry of fs.readdirSync(dataRootDir)) {
        if (!entry.startsWith('fb-create-') && !entry.startsWith('fb-filter-')) continue;
        if (existingProfs.has(entry) || activeCreatorProfiles.has(entry) || runningSet.has(entry)) continue;
        const fullData = path.join(dataRootDir, entry);
        try {
          const st = fs.statSync(fullData);
          if (!st.isDirectory()) continue;
          // Clean orphan data dirs older than 10 minutes quietly in background
          if ((now - (st.mtimeMs || st.birthtimeMs || 0)) >= 10 * 60 * 1000) {
            if (enqueueBackgroundDataDelete(fullData)) orphansRemoved++;
          }
        } catch {}
      }
    } catch {}
  }

  if (deleted.length || orphansRemoved) {
    console.log(`[AutoDelete24h] Queued background delete for ${deleted.length} expired (>24h) profile(s) & ${orphansRemoved} orphan data folder(s).`);
  }
  return { ok: true, enabled, deleted, orphansRemoved };
}

function startAutoDelete24hLoop(intervalMs = 10 * 60 * 1000) {
  if (_autoDelete24hTimer) return _autoDelete24hTimer;
  _autoDelete24hTimer = setInterval(() => {
    try { cleanupExpiredCreatorProfiles(); } catch {}
  }, intervalMs);
  if (typeof _autoDelete24hTimer.unref === 'function') {
    _autoDelete24hTimer.unref();
  }
  setTimeout(() => {
    try { cleanupExpiredCreatorProfiles(); } catch {}
  }, 8000).unref?.();
  return _autoDelete24hTimer;
}

async function saveAndSyncCreatorReport(sheetUrl, entry, log = () => {}) {
  const saved = saveCreatorReportEntry(entry);
  if (
    saved &&
    saved.status !== 'success' &&
    (saved.status === 'failed' || saved.status === 'cancelled' || saved.category === 'checkpoint' || saved.category === 'number_problem' || !saved.uid) &&
    sheetUrl &&
    String(sheetUrl).trim()
  ) {
    const syncRes = await pushReportToLiveSheet(sheetUrl, saved).catch(() => ({ ok: false }));
    if (syncRes?.ok && syncRes.tab) {
      log(`📤 Auto-synced to Google Sheet tab "${syncRes.tab}".`);
    }
  }
  return saved;
}

async function handleFatalFailureAndClose({ item, job, cleanPhone, finalName, uid = '', cookies = '', stage = 'Checkpoint', reason = 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").', page, connection, log }) {
  item.failStage = stage;
  item.failReason = reason;

  const cleanNum = String(cleanPhone || '').replace(/^\+/, '');
  let cleanUid = String(uid || item.uid || '').trim();
  let finalCookies = String(cookies || item.cookies || '').trim();
  if (stage === 'Checkpoint' && page && (!finalCookies || !cleanUid)) {
    const liveCk = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
    if (!cleanUid && liveCk?.uid) cleanUid = String(liveCk.uid).trim();
    if (!finalCookies && liveCk?.cookies) finalCookies = String(liveCk.cookies).trim();
  }
  if (cleanUid) item.uid = cleanUid;
  if (finalCookies) item.cookies = finalCookies;

  log(`⛔ [${stage}] ${reason}${cleanUid ? ` (UID: ${cleanUid})` : ''} — closing browser "${finalName}" cleanly...`);

  const sheetUrl = job?.payload?.sheetUrl || loadSheetUrl();

  if (stage !== 'Duplicate UID') {
    releaseClaimedUidIfOwner(cleanUid, finalName);
  }

  if (stage === 'Checkpoint') {
    try {
      const locRes = removeAccountLocally({ uid: cleanUid, profileName: finalName, number: cleanNum });
      if (locRes?.removed > 0) log(`🗑️ Removed checkpointed ID from local CSV/JSON.`);
    } catch {}
    if (sheetUrl && String(sheetUrl).trim() && (cleanUid || finalName)) {
      const shRes = await removeFromLiveSheet(sheetUrl, { uid: cleanUid, profileName: finalName, number: cleanNum }).catch(() => ({ ok: false }));
      if (shRes?.ok && shRes.deleted > 0) {
        log(`🗑️ Removed ${shRes.deleted} checkpointed row(s) from Google Sheet!`);
      }
    }
  }

  item.state = 'failed';
  item.error = reason;
  job.failed++;
  await Promise.all([
    closeCreatorBrowser(page, connection, finalName),
    saveAndSyncCreatorReport(sheetUrl, {
      number: cleanNum,
      otp: item.otp,
      femaleName: item.femaleName,
      profileName: finalName,
      uid: cleanUid,
      pass: String(item.password || '').trim(),
      cookies: finalCookies,
      status: 'failed',
      stage,
      reason
    }, log)
  ]);
}

function computeParallelWindowBounds(slotIndex = 0, totalSlots = 1, screenBounds = null, { mobileCompact = false } = {}) {
  const sx = Number.isFinite(Number(screenBounds?.x)) ? Number(screenBounds.x) : 0;
  const sy = Number.isFinite(Number(screenBounds?.y)) ? Number(screenBounds.y) : 0;
  const sw = Math.max(800, Number(screenBounds?.width) || 1366);
  const sh = Math.max(540, Number(screenBounds?.height) || 728);

  if (totalSlots <= 1) {
    if (!mobileCompact) return null;
    const winW = Math.min(504, sw);
    const winH = Math.min(860, sh);
    return { x: sx + Math.round((sw - winW) / 2), y: sy + Math.max(0, Math.round((sh - winH) / 2)), width: winW, height: winH };
  }

  const cols = totalSlots <= 3
    ? totalSlots
    : (totalSlots <= 6 ? Math.ceil(totalSlots / 2) : (totalSlots <= 8 ? 4 : Math.ceil(totalSlots / 2)));
  const rows = Math.ceil(totalSlots / cols);

  const gap = 4;
  const tileH = Math.floor((sh - gap * (rows - 1)) / rows);
  let rawTileW = Math.floor((sw - gap * (cols - 1)) / cols);
  if (mobileCompact) {
    rawTileW = Math.min(rawTileW, 504);
  }
  // Chromium desktop on Windows clamps minimum width around ~500px; keep rightmost tile inside screen
  const effectiveW = Math.max(rawTileW, Math.min(500, sw));

  const slot = Math.max(0, slotIndex % totalSlots);
  const col = slot % cols;
  const row = Math.floor(slot / cols);

  let x;
  if (rawTileW >= 500 || cols === 1) {
    x = sx + col * (rawTileW + gap);
  } else {
    const maxStartX = sx + Math.max(0, sw - effectiveW);
    x = Math.round(sx + (col * (maxStartX - sx)) / (cols - 1));
  }
  const y = sy + row * (tileH + gap);
  const width = (rawTileW >= 500 && col === cols - 1 && !mobileCompact) ? Math.max(360, (sx + sw) - x) : rawTileW;
  const height = row === rows - 1 ? Math.max(300, (sy + sh) - y) : tileH;

  return { x, y, width, height };
}

async function inspectRegPhoneValidation(page) {
  return page.evaluate(`(() => {
    const url = location.href;
    const bodyLower = (document.body?.innerText || '').toLowerCase();
    const isRateLimited =
      bodyLower.includes('we limit how often you can') ||
      bodyLower.includes("you can't use this feature") ||
      bodyLower.includes('protect the community from spam') ||
      bodyLower.includes('misusing this feature') ||
      bodyLower.includes('going too fast') ||
      bodyLower.includes('temporarily blocked') ||
      url.includes('/error');
    const isBlocked =
      bodyLower.includes("confirm you're human") ||
      bodyLower.includes('security check') ||
      /\\/checkpoint(\\/|\\?|$)/i.test(location.pathname || '');

    const isRedCss = (col) => {
      if (!col || col === 'none' || col === 'transparent') return false;
      const m = /rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)(?:\\s*,\\s*([\\d.]+))?\\s*\\)/i.exec(col);
      if (m) {
        const r = Number(m[1]), g = Number(m[2]), b = Number(m[3]);
        const a = m[4] === undefined ? 1 : Number(m[4]);
        return a > 0.25 && r >= 150 && r > g * 1.45 && r > b * 1.45;
      }
      const srgb = /color\\(srgb\\s+([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)(?:\\s*\\/\\s*([\\d.]+))?\\s*\\)/i.exec(col);
      if (srgb) {
        const r = Number(srgb[1]), g = Number(srgb[2]), b = Number(srgb[3]);
        const a = srgb[4] === undefined ? 1 : Number(srgb[4]);
        return a > 0.25 && r >= 0.52 && r > g * 1.65 && r > b * 1.65;
      }
      return false;
    };

    const inp = document.querySelector('[data-fc-target="filter-phone"]') ||
      document.querySelector('input[name="reg_email__"]') ||
      document.querySelector('input[type="tel"]');
    const currentVal = inp ? String(inp.value || '').trim() : '';

    let redBorder = false;
    let redText = '';
    let isBusy = false;
    const alertRe = /recently used|try a different number|different account|already in use|already registered|already an account|associated with|valid mobile|valid phone|invalid mobile|invalid phone|please enter a valid|unable to verify|cannot be used|not valid/i;

    if (inp) {
      if (inp.getAttribute('aria-invalid') === 'true') redBorder = true;
      let cur = inp;
      for (let i = 0; i < 6 && cur && cur !== document.body; i++) {
        const st = getComputedStyle(cur);
        if (
          isRedCss(st.borderTopColor) ||
          isRedCss(st.borderBottomColor) ||
          isRedCss(st.borderLeftColor) ||
          isRedCss(st.borderRightColor) ||
          isRedCss(st.outlineColor) ||
          isRedCss(st.boxShadow)
        ) {
          redBorder = true;
        }
        if (!isBusy && cur.querySelector('[role="progressbar"], [aria-busy="true"]')) {
          isBusy = true;
        }
        cur = cur.parentElement;
      }

      // Inspect wrapper/siblings around reg_email__ for Facebook's inline red alert message
      let box = inp.parentElement;
      for (let lvl = 0; lvl < 5 && box && box !== document.body; lvl++) {
        const nodes = box.querySelectorAll('[role="alert"], label, span, div, p');
        for (const n of nodes) {
          if (!n.offsetWidth && !n.offsetHeight) continue;
          const t = (n.innerText || '').replace(/\\s+/g, ' ').trim();
          if (!t || t.length < 8 || t.length > 260) continue;
          if (/^mobile number or email address$/i.test(t) || /^you may receive notifications/i.test(t)) continue;
          if (alertRe.test(t) || isRedCss(getComputedStyle(n).color)) {
            if (!redText || t.length < redText.length) redText = t;
          }
        }
        if (redText) break;
        box = box.parentElement;
      }
    }

    if (!redText && alertRe.test(bodyLower)) {
      const hits = [];
      for (const n of document.querySelectorAll('[role="alert"], [aria-live], div, span, p')) {
        if (!n.offsetWidth && !n.offsetHeight) continue;
        const t = (n.innerText || '').replace(/\\s+/g, ' ').trim();
        if (t && t.length >= 12 && t.length <= 240 && alertRe.test(t)) hits.push(t);
      }
      hits.sort((a, b) => a.length - b.length);
      if (hits[0]) redText = hits[0];
    }

    return {
      hasInput: !!inp,
      currentVal,
      hasRedError: Boolean(redBorder || redText),
      reason: redText || (redBorder ? 'Mobile number highlighted red on facebook.com/reg/.' : ''),
      isBusy,
      isRateLimited,
      isBlocked
    };
  })()`).catch(() => ({ hasInput: false, currentVal: '', hasRedError: false, reason: '', isBusy: false, isRateLimited: false, isBlocked: false }));
}

async function runFilterWorkerSlot(job, parsedProxy, { slotIndex = 0, parallelSlots = 1, stickySessionsEnabled = false, nextItemFn, requeueItemFn, hasActiveWorkersFn, onItemStartFn, onItemEndFn }) {
  const {
    screenBounds = null,
    sheetUrl = ''
  } = job.payload || {};
  const prefix = parallelSlots > 1 ? `[Filter #${slotIndex + 1}] ` : '[Filter] ';
  const log = (msg) => logJob(job, `${prefix}${msg}`);

  let connection = null;
  let page = null;
  let sessionName = null;
  let checkedInBrowser = 0;
  let needsPageReload = false;
  let needsBrowserRestart = false;

  const cleanupSlotBrowser = async () => {
    try { page?.session?.close?.(); } catch {}
    try { connection?.browser?.session?.close?.(); } catch {}
    page = null;
    connection = null;
    if (sessionName) {
      const targetName = sessionName;
      sessionName = null;
      activeCreatorProfiles.delete(targetName);
      await closeCreatorBrowser(null, null, targetName).catch(() => {});
      await deleteCreatorProfile(targetName, () => {}).catch(() => {});
    }
  };

  const waitForFilterPhoneInput = async (timeoutMs = 25000) => {
    let deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      deadline += await waitIfPaused(job);
      if (job.stopRequested || job.controller.signal.aborted) return null;
      await dismissCookieBanner(page, log);
      const st = await inspectRegPhoneValidation(page);
      if (st.isRateLimited || st.isBlocked) return { rateLimited: true };
      const loc = await locateInputByMeta(page, {
        tag: 'filter-phone',
        preferredSelectors: ['input[name="reg_email__"]', 'input[type="tel"]'],
        metaKeywords: ['mobile number or email', 'mobile number', 'phone number'],
        excludeTags: ['first', 'last', 'password'],
        allowPassword: false
      });
      if (loc && loc.found) return loc;
      await page.waitForTimeout(450);
    }
    return null;
  };

  const openFreshFilterBrowser = async () => {
    try {
      await cleanupSlotBrowser();
      await waitIfPaused(job);
      if (job.stopRequested || job.controller.signal.aborted) {
        return { ok: false, kind: 'aborted', reason: 'Stopped before browser launch.' };
      }

      const detected = detectInstalledChromeVersion();
      const profile = generateRandomProfile({ platforms: ['Windows'], locale: 'en-US' });
      profile.locale = 'en-US';
      profile.nativeGuestMode = true;
      profile.useGuestFlag = job.payload?.browserProfileMode !== 'fresh';
      profile.muteAudio = true;
      profile.skipUserAgentFlag = true;
      profile.skipCdpUaOverride = true;
      profile.hardwareAcceleration = 'default';
      profile.webgpu = 'on';
      profile.tlsFeaturesDisabled = false;
      profile.canvas = { mode: 'real' };
      profile.audioContext = { mode: 'real' };
      profile.clientRects = { mode: 'real' };
      profile.userAgent = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${detected.full} Safari/537.36`;

      const { parsedProxy: slotLiveProxy, stickySessionsEnabled: slotLiveSticky, proxyIndex: slotProxyIdx, poolSize: slotPoolSize } = await pickNextRuntimeProxy(job);
      const effectiveProxy = slotLiveProxy || parsedProxy;
      const effectiveSticky = slotLiveProxy ? slotLiveSticky : stickySessionsEnabled;
      const slotProxy = (effectiveProxy && effectiveSticky)
        ? applyProxyStickySession(effectiveProxy, `flt${slotIndex + 1}x${crypto.randomBytes(3).toString('hex')}`)
        : effectiveProxy;
      if (slotProxy) {
        profile.proxy = slotProxy;
        profile.webrtc = 'proxy-udp';
      } else {
        profile.webrtc = 'real';
      }

      const profilesDir = path.join(storageRoot, 'profiles');
      fs.mkdirSync(profilesDir, { recursive: true });
      const baseName = `fb-filter-${crypto.randomBytes(3).toString('hex')}`;
      sessionName = baseName;
      profile.name = sessionName;
      profile.folder = 'General';
      profile.createdAt = new Date().toISOString();
      activeCreatorProfiles.add(sessionName);
      fs.writeFileSync(path.join(profilesDir, sessionName + '.json'), JSON.stringify(profile, null, 2));

      const tileBounds = computeParallelWindowBounds(slotIndex, parallelSlots, screenBounds, { mobileCompact: false });
      const proxyBadge = (slotProxy && slotPoolSize > 1) ? ` [Proxy ${slotProxyIdx}/${slotPoolSize}: ${slotProxy.host}:${slotProxy.port}]` : '';
      log(`🌐 Launching Filter Guest Chrome${proxyBadge}${tileBounds ? ` [${tileBounds.width}x${tileBounds.height}]` : ''} → ${FB_FILTER_REG_URL}`);
      await startProfile(sessionName, tileBounds
        ? {
            startMaximized: false,
            ephemeralDebugPort: true,
            windowOverride: { width: tileBounds.width, height: tileBounds.height },
            windowPosition: { x: tileBounds.x, y: tileBounds.y },
            openUrl: FB_FILTER_REG_URL
          }
        : { startMaximized: true, openUrl: FB_FILTER_REG_URL }
      );

      const session = getSession(sessionName);
      if (!session || !session.cdpPort) throw new Error('Filter browser failed to expose CDP port.');
      connection = await connectOverCDP(session.cdpPort);
      page = attachPauseGateToPage(connection.page || await connection.context.newPage(), job);
      await page.session?.send('Page.enable', {}, 3000).catch(() => {});
      await page.forceActive().catch(() => {});
      await page.waitForTimeout(1200);
      const curFilterUrl = await page.evaluate(() => location.href, 2000).catch(() => '');
      if (!curFilterUrl || (!curFilterUrl.includes('facebook.com') && !curFilterUrl.startsWith('chrome-error:'))) {
        await page.goto(FB_FILTER_REG_URL, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      }

      const ready = await waitForFilterPhoneInput(70000);
      if (!ready || ready.rateLimited) {
        const isRl = !!ready?.rateLimited;
        const msg = isRl
          ? 'Facebook showed rate-limit / security check while loading /reg/.'
          : 'Timed out waiting for /reg/ phone field.';
        log(`⚠️ ${msg}`);
        await cleanupSlotBrowser();
        return { ok: false, kind: isRl ? 'rate_limit' : 'timeout', reason: msg };
      }
      checkedInBrowser = 0;
      needsPageReload = false;
      needsBrowserRestart = false;
      return { ok: true };
    } catch (err) {
      const msg = String(err?.message || err || 'Unknown browser launch error');
      const isAbort = job.stopRequested || job.controller.signal.aborted || /cancel|abort/i.test(msg);
      if (!isAbort) {
        log(`⚠️ Filter browser launch failed: ${msg}`);
      }
      await cleanupSlotBrowser();
      return { ok: false, kind: isAbort ? 'aborted' : 'launch_error', reason: msg };
    }
  };

  try {
    while (!job.stopRequested && !job.controller.signal.aborted) {
      const pausedMs = await waitIfPaused(job);
      if (job.stopRequested || job.controller.signal.aborted) break;
      if (pausedMs > 0 && slotIndex > 0) {
        await new Promise(r => setTimeout(r, slotIndex * 600 + Math.floor(Math.random() * 250)));
        await waitIfPaused(job);
        if (job.stopRequested || job.controller.signal.aborted) break;
      }

      const item = nextItemFn();
      if (!item) {
        if (hasActiveWorkersFn && hasActiveWorkersFn()) {
          await new Promise(r => setTimeout(r, 500));
          continue;
        }
        break;
      }

      if (onItemStartFn) onItemStartFn();
      try {
        item.state = 'running';
        const cleanPhone = String(item.phone || '').trim();
        const cleanNum = cleanPhone.replace(/^\+/, '');
        const pair = item.otp ? `${cleanNum}|${item.otp}` : cleanNum;
        item.femaleName = 'Filter Check';
        item.profileName = sessionName || '';

        let resolvedOutcome = false;
        let lastFailureKind = '';
        let lastFailureReason = '';
        for (let attempt = 0; attempt < 2 && !resolvedOutcome; attempt++) {
          if (job.stopRequested || job.controller.signal.aborted) break;

          if (!page || !page.isOpen() || needsBrowserRestart) {
            const opened = await openFreshFilterBrowser();
            if (!opened.ok) {
              lastFailureKind = opened.kind || 'launch_error';
              lastFailureReason = opened.reason || 'Filter browser failed to open.';
              if (opened.kind === 'aborted') break;
              needsBrowserRestart = true;
              await new Promise(r => setTimeout(r, 900));
              continue;
            }
            item.profileName = sessionName || '';
          } else if (needsPageReload || checkedInBrowser >= 10) {
            await page.evaluate('try { window.onbeforeunload = null; } catch {}').catch(() => {});
            await page.goto(FB_FILTER_REG_URL, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
            const ready = await waitForFilterPhoneInput(45000);
            if (!ready || ready.rateLimited) {
              lastFailureKind = ready?.rateLimited ? 'rate_limit' : 'timeout';
              lastFailureReason = ready?.rateLimited
                ? 'Facebook showed rate-limit / security check on reload.'
                : 'Timed out waiting for /reg/ phone field after reload.';
              needsBrowserRestart = true;
              continue;
            }
            checkedInBrowser = 0;
            needsPageReload = false;
          }

        const phoneLoc = await locateInputByMeta(page, {
          tag: 'filter-phone',
          preferredSelectors: ['input[name="reg_email__"]', 'input[type="tel"]'],
          metaKeywords: ['mobile number or email', 'mobile number', 'phone number'],
          excludeTags: ['first', 'last', 'password'],
          allowPassword: false
        });
        if (!phoneLoc || !phoneLoc.found) {
          needsBrowserRestart = true;
          continue;
        }

        // Focus phone input, clear previous value cleanly, and type/paste number
        await page.mouseMove(phoneLoc.x, phoneLoc.y);
        await page.waitForTimeout(80);
        await page.mouseClick(phoneLoc.x, phoneLoc.y);
        await page.waitForTimeout(100);
        await page.evaluate(`(() => {
          const el = document.querySelector('[data-fc-target="filter-phone"]') || document.querySelector('input[name="reg_email__"]');
          if (!el) return;
          el.focus();
          if (el.value) {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            if (setter) setter.call(el, '');
            else el.value = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
        })()`).catch(() => {});
        await page.waitForTimeout(80);
        await page.keyboardType(cleanPhone, 22);
        await page.waitForTimeout(150);

        // Verify value stuck; fallback direct React setter if keyboard skipped
        const typedVal = await page.evaluate(`document.querySelector('[data-fc-target="filter-phone"]')?.value || ''`).catch(() => '');
        if (String(typedVal).trim() !== cleanPhone) {
          await page.evaluate(`((v) => {
            const el = document.querySelector('[data-fc-target="filter-phone"]') || document.querySelector('input[name="reg_email__"]');
            if (!el) return;
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            if (setter) setter.call(el, v);
            else el.value = v;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          })(${JSON.stringify(cleanPhone)})`).catch(() => {});
        }

        // Click outside empty whitespace (blur trigger so Facebook runs live phone check)
        const outsidePt = await page.evaluate(`(() => {
          const vw = window.innerWidth, vh = window.innerHeight;
          const candidates = [
            [Math.max(16, Math.round(vw * 0.08)), Math.round(vh * 0.35)],
            [Math.min(vw - 20, Math.round(vw * 0.92)), Math.round(vh * 0.35)],
            [Math.round(vw * 0.5), 40]
          ];
          for (const [cx, cy] of candidates) {
            const hit = document.elementFromPoint(cx, cy);
            if (hit && !hit.closest('a, button, input, select, label, [role="button"]')) {
              return { x: cx, y: cy };
            }
          }
          const h1 = document.querySelector('h1, h2');
          if (h1) {
            const r = h1.getBoundingClientRect();
            if (r.width > 10 && r.height > 10) return { x: r.left + 8, y: r.top + r.height / 2 };
          }
          return { x: 24, y: 200 };
        })()`).catch(() => ({ x: 24, y: 200 }));

        await page.mouseMove(outsidePt.x, outsidePt.y);
        await page.waitForTimeout(60);
        await page.mouseClick(outsidePt.x, outsidePt.y);
        await page.evaluate(`(() => {
          const el = document.querySelector('[data-fc-target="filter-phone"]') || document.querySelector('input[name="reg_email__"]');
          if (el && document.activeElement === el) el.blur();
          if (el) el.dispatchEvent(new Event('blur', { bubbles: true }));
        })()`).catch(() => {});

        // Poll Facebook blur validation (up to 3.8s normal, +1.2s if busy spinner active)
        let checkDeadline = Date.now() + 3800;
        let extendedForBusy = false;
        let finalCheckState = null;
        while (Date.now() < checkDeadline) {
          checkDeadline += await waitIfPaused(job);
          if (job.stopRequested || job.controller.signal.aborted) break;
          await page.waitForTimeout(350);
          const st = await inspectRegPhoneValidation(page);
          finalCheckState = st;
          if (st.isRateLimited || st.isBlocked) break;
          if (st.hasRedError) break;
          if (st.isBusy && !extendedForBusy) {
            extendedForBusy = true;
            checkDeadline += 1200;
          }
        }

        if (job.stopRequested || job.controller.signal.aborted) {
          item.state = 'cancelled';
          item.error = 'Cancelled during filter check.';
          break;
        }

        if (finalCheckState && (finalCheckState.isRateLimited || finalCheckState.isBlocked)) {
          lastFailureKind = 'rate_limit';
          lastFailureReason = 'Facebook rate-limit / security check triggered during phone check.';
          log(`⚠️ Rate-limit/block while checking ${pair} — rotating fresh Guest browser...`);
          needsBrowserRestart = true;
          continue;
        }

        checkedInBrowser++;
        job._filterFailureStreak = 0;
        if (finalCheckState && finalCheckState.hasRedError) {
          const reason = finalCheckState.reason || 'Phone number rejected / highlighted red on facebook.com/reg/.';
          item.state = 'failed';
          item.failStage = 'Failed Number';
          item.failReason = reason;
          item.error = reason;
          job.failed++;
          needsPageReload = true; // Reload so red validation never leaks to next number

          const savedRep = saveCreatorReportEntry({
            number: cleanNum,
            otp: item.otp,
            femaleName: 'Filter Check',
            profileName: sessionName || '',
            uid: '',
            status: 'failed',
            category: 'number_problem',
            stage: 'Failed Number',
            reason
          });
          let sheetNote = '';
          if (sheetUrl && sheetUrl.trim()) {
            const syncRes = await pushReportToLiveSheet(sheetUrl, savedRep);
            sheetNote = syncRes.ok ? ` → Sheet "${syncRes.tab || 'Failed Number'}"` : ` (Sheet err: ${syncRes.message})`;
          }
          log(`❌ [Failed Number] ${pair} — ${reason}${sheetNote}`);
          resolvedOutcome = true;
        } else {
          const reason = 'Verified clean on facebook.com/reg/?entry_point=login (no red alert).';
          item.state = 'completed';
          item.failStage = 'Valid Number';
          item.failReason = reason;
          item.sheetSynced = false;
          job.completed++;

          const savedRep = saveCreatorReportEntry({
            number: cleanNum,
            otp: item.otp,
            femaleName: 'Filter Check',
            profileName: sessionName || '',
            uid: '',
            status: 'valid',
            category: 'valid_number',
            stage: 'Valid Number',
            reason
          });
          let sheetNote = '';
          if (sheetUrl && sheetUrl.trim()) {
            const syncRes = await pushReportToLiveSheet(sheetUrl, savedRep);
            if (syncRes.ok) item.sheetSynced = true;
            sheetNote = syncRes.ok ? ` → Sheet "${syncRes.tab || 'Valid Number'}"` : ` (Sheet err: ${syncRes.message})`;
          }
          log(`✅ [Valid Number] ${pair}${sheetNote}`);
          resolvedOutcome = true;
        }
        }

        if (!resolvedOutcome && item.state === 'running') {
          if (requeueItemFn) {
            requeueItemFn(item);
          } else {
            item.state = 'queued';
          }
          await cleanupSlotBrowser();
          job._filterFailureStreak = (job._filterFailureStreak || 0) + 1;
          const threshold = lastFailureKind === 'launch_error' ? 2 : 3;
          const reasonText = lastFailureReason || 'Filter browser hit rate-limit/network block twice.';
          if (!job.stopRequested && !job.controller.signal.aborted && job._filterFailureStreak >= threshold) {
            log(`⏸️ [Auto-Pause] ${reasonText} — returning unchecked "${pair}" to queue!`);
            pauseFbCreatorJob(job.id, { autoReason: reasonText, phone: pair });
          } else {
            log(`🔄 [Unchecked] ${pair} returned to queue (${reasonText})`);
          }
        }
      } finally {
        if (onItemEndFn) onItemEndFn();
      }
    }
  } finally {
    await cleanupSlotBrowser();
  }
}

async function waitIfPaused(job, extraSignal = null) {
  if (!job || !job.paused) return 0;
  if (job.stopRequested || job.controller?.signal?.aborted || extraSignal?.aborted) return 0;
  const pausedAt = Date.now();
  await new Promise((resolve) => {
    if (!job._pauseWaiters) job._pauseWaiters = new Set();
    const entry = { resolve };
    job._pauseWaiters.add(entry);
    const sig = job.controller?.signal;
    const onAbort = () => {
      job._pauseWaiters?.delete(entry);
      sig?.removeEventListener('abort', onAbort);
      extraSignal?.removeEventListener('abort', onAbort);
      resolve();
    };
    if (sig) sig.addEventListener('abort', onAbort, { once: true });
    if (extraSignal) extraSignal.addEventListener('abort', onAbort, { once: true });
  });
  return Math.max(0, Date.now() - pausedAt);
}

function attachPauseGateToPage(page, job, extraSignal = null) {
  if (!page || !job || page._pauseGateAttached) return page;
  page._pauseGateAttached = true;
  const methods = ['waitForTimeout', 'evaluate', 'mouseClick', 'mouseMove', 'touchTap', 'insertText', 'humanType', 'keyboardType', 'keyboardPress', 'goto', 'reload'];
  for (const m of methods) {
    if (typeof page[m] !== 'function') continue;
    const orig = page[m].bind(page);
    page[m] = async (...args) => {
      if (extraSignal?.aborted) throw new Error('AUTO_PAUSE_IP_CLOSE');
      await waitIfPaused(job, extraSignal);
      if (job.controller?.signal?.aborted) throw new Error('Cancelled by user');
      if (extraSignal?.aborted) throw new Error('AUTO_PAUSE_IP_CLOSE');
      let res;
      if (m === 'waitForTimeout' && extraSignal) {
        res = await new Promise((resolve, reject) => {
          const onExtraAbort = () => reject(new Error('AUTO_PAUSE_IP_CLOSE'));
          extraSignal.addEventListener('abort', onExtraAbort, { once: true });
          orig(...args).then(
            (v) => { extraSignal.removeEventListener('abort', onExtraAbort); resolve(v); },
            (e) => { extraSignal.removeEventListener('abort', onExtraAbort); reject(e); }
          );
        });
      } else {
        res = await orig(...args);
      }
      if (extraSignal?.aborted) throw new Error('AUTO_PAUSE_IP_CLOSE');
      await waitIfPaused(job, extraSignal);
      if (job.controller?.signal?.aborted) throw new Error('Cancelled by user');
      if (extraSignal?.aborted) throw new Error('AUTO_PAUSE_IP_CLOSE');
      return res;
    };
  }
  return page;
}

async function runSingleAccountItem(job, item, parsedProxy, { slotIndex = 0, parallelSlots = 1, stickySessionsEnabled = false, allowFreshBrowserRetry = true, preOtpRetryCount = 0, maxPreOtpRetries = 1, proxyIndex = 0, poolSize = 0 } = {}) {
  const {
    platform = 'Windows',
    browserProfileMode = 'guest',
    limitedMode = false,
    limitedResendOtp = false,
    alwaysRandomUa = true,
    customUserAgent = '',
    folder = 'General',
    autoFill = true,
    warmupFirst = true,
    auto2fa = true,
    autoExport = true,
    autoProfilePic = false,
    profilePicFolder = '',
    aiPicFallback = true,
    autoCreatePage = false,
    sheetUrl = '',
    customFirstName = '',
    customLastName = '',
    screenBounds = null,
    password = '',
    randomPassword = false
  } = job.payload;

  const prefix = job.total > 1 ? `[#${item.index}] ` : '';
  const log = (msg) => logJob(job, `${prefix}${msg}`);

  const cleanPhone = String(item.phone || '').trim();
  let connection = null;
  let page = null;
  let finalName = '';
  let keepProfile = false;
  let otpSubmitted = false;
  let reportEntrySaved = false;
  let activeItemProxy = null;
  let resolvedProxyIp = '';
  const preOtpAbortCtrl = new AbortController();
  if (!job._preOtpControllers) job._preOtpControllers = new Set();
  job._preOtpControllers.add(preOtpAbortCtrl);

  try {
    item.state = 'running';

    // 1. Pick Platform & Clean Native Guest-Style Chrome Configuration
    const targetSignupUrl = limitedMode ? FB_LIMITED_SIGNUP_URL : FB_SIGNUP_URL;
    const targetPlatform = limitedMode
      ? (platform === 'iPhone' ? 'iPhone' : 'Android')
      : (platform === 'random'
          ? (Math.random() > 0.3 ? 'Windows' : 'Android')
          : (['Windows', 'macOS', 'Linux', 'Android', 'iPhone'].includes(platform) ? platform : 'Windows'));

    const inferredProxyGeo = parsedProxy ? inferCountryFromProxy(parsedProxy.raw || parsedProxy.username || parsedProxy.host || job.payload?.proxyString || '') : null;
    const matchedLocale = (inferredProxyGeo?.locale && /^en-(GB|US|AU|CA|IE|NZ)$/i.test(inferredProxyGeo.locale))
      ? inferredProxyGeo.locale
      : 'en-US';
    const useGuestBrowser = browserProfileMode !== 'fresh';
    const profile = generateRandomProfile({ platforms: [targetPlatform], locale: matchedLocale });
    profile.locale = matchedLocale;
    profile.nativeGuestMode = true;
    profile.useGuestFlag = useGuestBrowser;
    profile.hardwareAcceleration = 'default';
    profile.webgpu = 'on';
    profile.tlsFeaturesDisabled = false;
    profile.canvas = { mode: 'real' };
    profile.audioContext = { mode: 'real' };
    profile.clientRects = { mode: 'real' };
    profile.webrtc = parsedProxy ? 'proxy-udp' : 'real';

    if (limitedMode) {
      profile.limitedMode = true;
      profile.muteAudio = true;
    }

    if (targetPlatform === 'Windows') {
      // Exact genuine Windows Chrome (matching Guest Browser / Inspect Mobile Mode with zero UA or JS mismatch)
      const detected = detectInstalledChromeVersion();
      profile.userAgent = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${detected.full} Safari/537.36`;
      profile.skipUserAgentFlag = true;
      profile.skipCdpUaOverride = true;
    } else if (alwaysRandomUa !== false || !customUserAgent.trim() || job.total > 1 || limitedMode) {
      if (!job._recentUas) job._recentUas = new Set();
      if (job._recentUas.size >= 8) job._recentUas.clear();
      profile.userAgent = generateRandomUserAgent(targetPlatform, {
        slotIndex,
        excludeUas: job._recentUas
      });
      job._recentUas.add(profile.userAgent);
      profile.skipUserAgentFlag = true;
    } else {
      profile.userAgent = customUserAgent.trim();
    }

    item.userAgent = profile.userAgent;
    job.userAgent = profile.userAgent;
    const modeBanner = limitedMode
      ? (targetPlatform === 'Android'
          ? '📱 Limited Mobile Mode (Android Chrome · Native DevTools) — '
          : (targetPlatform === 'iPhone'
              ? '📱 Limited Mobile Mode (iPhone DevTools · Native) — '
              : '📱 Limited Mobile Mode (Guest Inspect Mobile · Native Chrome) — '))
      : (useGuestBrowser ? '🌐 Native Guest-Style Chrome — ' : '🆕 Fresh Chrome Profile — ');
    log(`${modeBanner}UA (${targetPlatform}): ${profile.userAgent} [${useGuestBrowser ? 'Direct Native FP' : 'Fresh Normal Profile'}]`);

    // 2. Assign Folder, Fresh Unique Sticky Proxy Session & Profile Name
    const cleanFolder = (typeof folder === 'string' && folder.trim()) ? folder.trim() : 'General';
    profile.folder = cleanFolder;
    const itemProxy = (parsedProxy && stickySessionsEnabled)
      ? applyProxyStickySession(parsedProxy, `fb${item.index}x${crypto.randomBytes(3).toString('hex')}`)
      : parsedProxy;
    activeItemProxy = itemProxy;
    if (itemProxy) {
      profile.proxy = itemProxy;
      // Never leak real local/ISP IP via WebRTC when running behind a proxy
      if (profile.webrtc === 'real') profile.webrtc = 'proxy-udp';
      if (poolSize > 1) {
        log(`🌐 Using Proxy [${proxyIndex}/${poolSize}]: ${itemProxy.scheme}://${itemProxy.host}:${itemProxy.port}`);
      }
      if (stickySessionsEnabled && itemProxy.username && itemProxy.username !== parsedProxy?.username) {
        log(`🔒 Dedicated Sticky Proxy Session: ${itemProxy.username}`);
      }
    }

    const profilesDir = path.join(storageRoot, 'profiles');
    fs.mkdirSync(profilesDir, { recursive: true });
    const existingNames = new Set(listProfiles());
    const baseName = `fb-create-${crypto.randomBytes(3).toString('hex')}`;
    finalName = baseName;
    let idx = 2;
    while (existingNames.has(finalName)) {
      finalName = `${baseName}-${idx++}`;
    }
    profile.name = finalName;
    profile.createdAt = new Date().toISOString();
    numberNewProfile(profile, profilesDir);

    activeCreatorProfiles.add(finalName);
    const profileFile = path.join(profilesDir, finalName + '.json');
    fs.writeFileSync(profileFile, JSON.stringify(profile, null, 2));
    item.profileName = finalName;
    job.profileName = finalName;
    log(`Created temporary session profile "${finalName}" (will be saved only if account confirms).`);

    // 3. Resolve Name (Custom Name List w/ Repeat or Random Fallback) & Gender + Birthday
    const prevName = String(item.femaleName || '').trim();
    const prevBirthday = String(item.birthday || '').trim();
    const identity = resolveCreatorNameAndGender({
      itemIndex: item.index,
      payload: job.payload,
      limitedMode,
      prevName,
      retryAttempt: preOtpRetryCount + (item._dupUidRetryDone ? 1 : 0)
    });
    const targetGender = identity.gender;
    const targetGenderLabel = identity.genderLabel;
    const usedCustomName = identity.usedCustomName;
    const firstName = identity.firstName;
    const lastName = identity.lastName;
    let birthday = generateRandomBirthday(limitedMode ? { minYear: 1980, maxYear: 1989 } : undefined);
    for (let bTry = 0; bTry < 4 && prevBirthday && birthday.display === prevBirthday; bTry++) {
      birthday = generateRandomBirthday(limitedMode ? { minYear: 1980, maxYear: 1989 } : undefined);
    }
    item.femaleName = `${firstName} ${lastName}`;
    item.birthday = birthday.display;
    item.gender = targetGenderLabel;
    job.femaleName = item.femaleName;
    job.birthday = birthday.display;
    job.gender = targetGenderLabel;

    const isMobileCompact = targetPlatform === 'iPhone' || targetPlatform === 'Android' || limitedMode;
    const tileBounds = computeParallelWindowBounds(slotIndex, parallelSlots, screenBounds, { mobileCompact: isMobileCompact });
    if (isMobileCompact) {
      const winW = tileBounds?.width || 504;
      const winH = tileBounds?.height || 860;
      const devDpr = (targetPlatform === 'iPhone' || targetPlatform === 'Android') ? Number(profile.dpr || 3) : 2.625;
      const [rw, rh] = String(profile.screenResolution || '1170_2532').split('_').map(Number);
      const devH = Math.max(844, (targetPlatform === 'iPhone' || targetPlatform === 'Android') && rh > 0 ? Math.round(rh / devDpr) : 844);
      const viewportW = Math.min(484, Math.max(390, winW - 18));
      profile.mobileDeviceMetrics = {
        width: viewportW,
        height: Math.min(devH, Math.max(660, winH - 120)),
        screenWidth: viewportW,
        screenHeight: devH,
        deviceScaleFactor: devDpr,
        mobile: true
      };
      try { fs.writeFileSync(profileFile, JSON.stringify(profile, null, 2)); } catch {}
    }

    // 4. Launch Chrome Browser with Proxy, Matched Timezone/Geo & Random UA
    await waitIfPaused(job);
    if (job.controller.signal.aborted || job.stopRequested) {
      throw new Error('Cancelled by user');
    }
    const warmSites = ['https://en.wikipedia.org/wiki/Main_Page', 'https://www.google.com/', 'https://www.bing.com/'];
    const warmSite = warmSites[Math.floor(Math.random() * warmSites.length)];
    const initialUrl = limitedMode
      ? targetSignupUrl
      : (warmupFirst !== false ? warmSite : targetSignupUrl);
    log(tileBounds
      ? `Launching Chrome browser window [Slot ${slotIndex + 1}/${parallelSlots}: ${tileBounds.width}x${tileBounds.height} @ ${tileBounds.x},${tileBounds.y}]...`
      : 'Launching Chrome browser window with proxy & geo-matched fingerprint...');
    await startProfile(finalName, tileBounds
      ? {
          startMaximized: false,
          ephemeralDebugPort: true,
          windowOverride: { width: tileBounds.width, height: tileBounds.height },
          windowPosition: { x: tileBounds.x, y: tileBounds.y },
          openUrl: initialUrl
        }
      : {
          startMaximized: true,
          openUrl: initialUrl
        }
    );

    if (job.controller.signal.aborted) {
      throw new Error('Cancelled by user');
    }
    if (preOtpAbortCtrl.signal.aborted) {
      throw new Error('AUTO_PAUSE_IP_CLOSE');
    }

    const session = getSession(finalName);
    if (!session || !session.cdpPort) {
      throw new Error('Browser launched but CDP port could not be detected.');
    }
    if (session?.geo?.ip) {
      resolvedProxyIp = String(session.geo.ip).trim();
    }

    connection = await connectOverCDP(session.cdpPort);
    page = attachPauseGateToPage(connection.page || await connection.context.newPage(), job, preOtpAbortCtrl.signal);

    if (page?.session) {
      await page.session.send('Page.enable', {}, 3000).catch(() => {});
      page.session.on('Page.javascriptDialogOpening', () => {
        page.session?.send?.('Page.handleJavaScriptDialog', { accept: true }, 2000).catch(() => {});
      });
    }

    await page.forceActive().catch(() => {});
    if (tileBounds && typeof page.setWindowBounds === 'function') {
      await page.setWindowBounds({
        left: tileBounds.x,
        top: tileBounds.y,
        width: tileBounds.width,
        height: tileBounds.height,
        windowState: 'normal'
      }).catch(() => {});
    } else if (typeof page.setWindowState === 'function') {
      await page.setWindowState('maximized').catch(() => {});
    }

    if (limitedMode && autoFill !== false) {
      log(`🌐 Opening Limited Mobile signup directly: ${targetSignupUrl}`);
      await page.waitForTimeout(350);
      await dismissCookieBanner(page);
      const curLimUrl = await page.evaluate(() => location.href).catch(() => '');
      if (!/limited\.facebook\.com\/reg/i.test(curLimUrl)) {
        await page.goto(targetSignupUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(400);
        await dismissCookieBanner(page);
      }
    } else if (warmupFirst !== false) {
      log(`Pre-warming browser cookies & history (${warmSite.replace(/^https?:\/\//, '').split('/')[0]})...`);
      await page.waitForTimeout(900 + Math.floor(Math.random() * 500));
      await page.evaluate(() => { try { window.scrollBy(0, 140); } catch {} }).catch(() => {});
      if (typeof page.mouseMove === 'function') {
        await page.mouseMove(280 + Math.floor(Math.random() * 260), 220 + Math.floor(Math.random() * 180)).catch(() => {});
      }

      {
        log('Warming up facebook.com homepage (building unique datr cookie & session)...');
        await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        const warmDeadline = Date.now() + 5500;
        let clickedBtn = null;
        await page.waitForTimeout(1800 + Math.floor(Math.random() * 900));
        await page.evaluate(() => { try { window.scrollBy(0, 90); } catch {} }).catch(() => {});
        while (Date.now() < warmDeadline) {
          if (job.controller.signal.aborted) throw new Error('Cancelled by user');
          await dismissCookieBanner(page);
          clickedBtn = await clickButtonByTexts(page, ['create new account', 'create a new account', 'get started'], ['create new account', 'get started']);
          if (clickedBtn) break;
          await page.waitForTimeout(450);
        }
        if (typeof page.mouseMove === 'function') {
          await page.mouseMove(300 + Math.floor(Math.random() * 350), 240 + Math.floor(Math.random() * 200)).catch(() => {});
        }
        if (clickedBtn) {
          log(`Clicked "${clickedBtn}" on homepage...`);
          await page.waitForTimeout(900);
          const formDeadline = Date.now() + 8000;
          while (Date.now() < formDeadline) {
            await dismissCookieBanner(page, log);
            const check = await locateNameInputs(page);
            if (check && check.found) break;
            await page.waitForTimeout(450);
          }
        }
        const alreadyForm = await locateNameInputs(page);
        if (!alreadyForm || !alreadyForm.found) {
          const curSignupUrl = await page.evaluate(() => location.href, 2500).catch(() => '');
          if (!curSignupUrl || !/\/reg(\/|\?|$)|\/r\.php|\/ig\/login_vi/i.test(curSignupUrl)) {
            log(`Opening signup page: ${targetSignupUrl}`);
            await page.goto(targetSignupUrl, { waitUntil: 'commit', timeout: 15000 }).catch(() => {});
            await page.waitForTimeout(600);
          }
        }
      }
    } else {
      log(`Opening ${limitedMode ? 'Limited Mobile ' : ''}signup page: ${targetSignupUrl}`);
      const currentUrl = await page.evaluate(() => location.href, 4000).catch(() => '');
      if (!currentUrl || (!currentUrl.includes('/reg') && !currentUrl.includes('/r.php') && !currentUrl.includes('/ig/login_view'))) {
        await page.goto(targetSignupUrl, { waitUntil: 'commit', timeout: 15000 }).catch(() => {});
      }
      await page.waitForTimeout(450);
      if (typeof page.mouseMove === 'function') {
        await page.mouseMove(260 + Math.floor(Math.random() * 320), 190 + Math.floor(Math.random() * 180)).catch(() => {});
      }
    }

    if (autoFill === false) {
      keepProfile = true;
      log('Browser is open on Facebook signup page (Auto-fill disabled).');
      item.state = 'completed';
      job.completed++;
      return;
    }

    // 5-11. Signup Form, Wizard & OTP Submission (auto-rotates IP in fresh browser on any pre-OTP block/rate-limit)
    const overridePass = String(item._dupUidOverridePassword || '').trim();
    const cleanPassword = overridePass || (randomPassword ? generateRandomPassword() : String(password || ''));
    if (cleanPassword) item.password = cleanPassword;
    let phoneOk = false;
    let passOk = false;
    let otpFinished = false;
    let featureLimitRetryUsed = false;

    const triggerFatalOrFreshRetry = async (stage, reason, { allowRetryRateLimit = false, countDirectThrottle = true, isIpBlock = false } = {}) => {
      const explicitScreenshotIpBlock = isIpBlock || /temporarily blocked|misusing this feature|going too fast/i.test(String(reason || ''));
      if (!parsedProxy && !otpSubmitted && !item.uid && !job.controller.signal.aborted && !job.stopRequested && explicitScreenshotIpBlock) {
        log(`🚨 [Auto-Pause — IP Blocked] "${reason}" — pausing ALL slots, closing active pre-OTP browsers & keeping unused numbers in queue!`);
        pauseFbCreatorJob(job.id, { autoReason: reason, phone: cleanPhone });
        if (job._preOtpControllers) {
          for (const ctrl of job._preOtpControllers) {
            if (ctrl !== preOtpAbortCtrl && !ctrl.signal.aborted) {
              try { ctrl.abort(new Error('AUTO_PAUSE_IP_CLOSE')); } catch {}
            }
          }
        }
        await closeCreatorBrowser(page, connection, finalName).catch(() => {});
        page = null;
        connection = null;
        reportEntrySaved = true;
        return 'auto_pause_requeue';
      }
      if (allowRetryRateLimit && allowFreshBrowserRetry && !otpSubmitted && !item.uid && !job.controller.signal.aborted && !job.stopRequested) {
        log(`🔄 [${stage}] Rate-limit / pre-OTP notice ("${reason}") — OTP unused! Closing browser "${finalName}" and retrying SAME number with NEW browser, NEW name & NEW DOB (${preOtpRetryCount + 1}/${maxPreOtpRetries})...`);
        await closeCreatorBrowser(page, connection, finalName).catch(() => {});
        page = null;
        connection = null;
        return 'fresh_retry_rate_limit';
      }
      await handleFatalFailureAndClose({
        item,
        job,
        cleanPhone,
        finalName,
        uid: item.uid || '',
        stage,
        reason,
        page,
        connection,
        log
      });
      page = null;
      connection = null;
      reportEntrySaved = true;
      return 'failed';
    };

    for (let signupAttempt = 0; signupAttempt < 2; signupAttempt++) {
      if (signupAttempt > 0) {
        log('🔄 Re-filling signup form (Name, Birthday, Gender, Phone, Password) cleanly after clicking "OK"...');
        await page.waitForTimeout(700);
        const postOkName = await locateNameInputs(page);
        if (!postOkName || !postOkName.found) {
          // Clicking "OK" mid-wizard often leaves /reg/ on Phone/Gender instead of Name — clear beforeunload & reload fresh signup URL immediately.
          await page.evaluate('window.onbeforeunload = null; window.addEventListener("beforeunload", function(e){ e.stopImmediatePropagation(); }, true);', 1500).catch(() => {});
          await page.session?.send?.('Page.handleJavaScriptDialog', { accept: true }, 1500).catch(() => {});
          await page.goto(targetSignupUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
          await page.waitForTimeout(350);
        }
      }

      log('Waiting for Facebook signup form (First name & Last name fields)...');
      const located = await waitForSignupForm(page, log, targetSignupUrl, {
        timeoutMs: signupAttempt > 0 ? 30000 : 75000,
        instantRateLimitExit: allowFreshBrowserRetry || !parsedProxy,
        job: { ...job, preOtpSignal: preOtpAbortCtrl.signal }
      });
      if (located && located.rateLimited) {
        const isIpHit = !!located.isIpBlocked;
        const resOutcome = await triggerFatalOrFreshRetry(
          'Signup Form',
          isIpHit
            ? 'You\'re Temporarily Blocked ("It looks like you were misusing this feature by going too fast.").'
            : 'Facebook rate limit ("We limit how often you can post, comment or do other things...") persisted after clicking OK.',
          { allowRetryRateLimit: true, isIpBlock: isIpHit }
        );
        return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
      }
      if (!located || !located.found) {
        if (featureLimitRetryUsed || (allowFreshBrowserRetry && parsedProxy)) {
          const resOutcome = await triggerFatalOrFreshRetry(
            'Signup Form',
            'Signup form fields did not load cleanly on this IP.',
            { allowRetryRateLimit: true }
          );
          return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
        }
        throw new Error('Could not find First name / Last name fields on signup page.');
      }

      // 6. Fast-paste Name (plus natural pause before Next in Limited Mode so FB doesn't trigger speed block)
      log(`Fast-pasting ${usedCustomName ? 'custom' : targetGender} name: "${firstName} ${lastName}" (${targetGenderLabel})...`);
      const fnOk = await fillNameFieldHuman(page, 'first', firstName, { fastPaste: true });
      await page.waitForTimeout(limitedMode ? 220 : 80);
      const lnOk = await fillNameFieldHuman(page, 'last', lastName, { fastPaste: true });
      if (!fnOk || !lnOk) {
        throw new Error('Signup form opened, but could not fill name fields cleanly.');
      }
      if (limitedMode) {
        await page.waitForTimeout(450 + Math.floor(Math.random() * 250));
      }

      // 7-10. Birthday, Gender (Female), Mobile Number & Password — order-independent for Desktop AND Mobile/Limited wizards
      let birthdayDone = false;
      let genderDone = false;
      let phoneDone = !cleanPhone;
      let passDone = !cleanPassword;
      let phoneRetries = 0;
      let genderRetries = 0;
      phoneOk = false;
      passOk = false;
      let retryAfterFeatureLimit = false;

      for (let wizardStep = 0; wizardStep < 10; wizardStep++) {
        const flPre = await handleFeatureLimitScreen(page, log, { instantExit: allowFreshBrowserRetry || !parsedProxy });
        if (flPre === 'dismissed' && !featureLimitRetryUsed && !parsedProxy && !allowFreshBrowserRetry) {
          featureLimitRetryUsed = true;
          retryAfterFeatureLimit = true;
          break;
        }
        if (flPre !== 'none') {
          const isIpHit = flPre === 'ip_blocked';
          const resOutcome = await triggerFatalOrFreshRetry(
            'Signup Form',
            isIpHit
              ? 'You\'re Temporarily Blocked ("It looks like you were misusing this feature by going too fast.").'
              : 'Facebook rate limit ("We limit how often you can post, comment or do other things...") appeared during signup steps.',
            { allowRetryRateLimit: true, isIpBlock: isIpHit }
          );
          return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
        }

        let ctrl = await detectSignupControls(page);

        // If Facebook stayed on "Enter your phone number" with an empty input after Next, allow 1 clean re-type.
        if (phoneDone && cleanPhone && ctrl.hasPhone && phoneRetries < 1) {
          const phoneValNow = await page.evaluate(`(() => {
            const sels = ['[data-fc-target="phone"]', 'input[name="reg_email__"]', 'input[type="tel"]'];
            for (const s of sels) {
              const el = document.querySelector(s);
              if (el && el.offsetWidth > 0 && el.offsetHeight > 0) return (el.value || '').trim();
            }
            const vis = Array.from(document.querySelectorAll('input')).filter(el => {
              if (el.closest('[aria-hidden="true"], [hidden]')) return false;
              const t = (el.getAttribute('type') || 'text').toLowerCase();
              if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image', 'password'].includes(t)) return false;
              const r = el.getBoundingClientRect();
              return r.width > 40 && r.height > 16 && r.right > 0 && r.left < window.innerWidth;
            });
            return vis.length === 1 ? (vis[0].value || '').trim() : '__skip__';
          })()`).catch(() => '__skip__');
          if (phoneValNow === '') {
            phoneDone = false;
            phoneRetries++;
          }
        }

        // If Facebook stayed on "What's your gender?" (e.g. "Please select your gender"), retry selecting cleanly.
        if (genderDone && ctrl.hasGender && genderRetries < 3) {
          const genderStillUnselected = await page.evaluate(`(() => {
            const lower = (document.body?.innerText || '').toLowerCase();
            if (lower.includes('please select your gender')) return true;
            const anyChecked = Array.from(document.querySelectorAll('input[type="radio"]')).some(r => r.checked) ||
              Array.from(document.querySelectorAll('[role="radio"][aria-checked="true"]')).length > 0;
            const hasGenderPrompt = lower.includes("what's your gender");
            return hasGenderPrompt && !anyChecked;
          })()`).catch(() => false);
          if (genderStillUnselected) {
            log('🔁 Gender screen active / unselected ("Please select your gender") — re-selecting gender...');
            genderDone = false;
            genderRetries++;
          }
        }

        if (!birthdayDone && ctrl.hasBirthday) {
          log(`Selecting Birthday: ${birthday.monthName} ${birthday.day}, ${birthday.year}...`);
          await page.waitForTimeout(550 + Math.floor(Math.random() * 450));
          const { monthOk, dayOk, yearOk } = await fillBirthdaySmart(page, birthday);
          log(`Birthday → Month:${monthOk ? 'OK' : 'Skip'} Day:${dayOk ? 'OK' : 'Skip'} Year:${yearOk ? 'OK' : 'Skip'}`);
          birthdayDone = true;
        }

        if (!genderDone && ctrl.hasGender) {
          await page.waitForTimeout(250);
          let genderOk = await selectGender(page, targetGender);
          if (!genderOk) {
            await page.waitForTimeout(250);
            genderOk = await selectGender(page, targetGender);
          }
          log(`Gender (${targetGender === 'male' ? 'Male' : 'Female'}) → ${genderOk ? 'OK' : 'Retry on Next'}`);
          genderDone = !!genderOk;
        }

        let phoneTypedThisStep = false;
        if (!phoneDone && (ctrl.hasPhone || (!ctrl.hasBirthday && !ctrl.hasGender && !ctrl.hasPassword && wizardStep > 0))) {
          await page.waitForTimeout(120);
          const switchToMobileFirst = await clickButtonByTexts(page, [
            'sign up with mobile number', 'use mobile number', 'sign up with phone', 'sign up with phone number',
            'use your mobile number', 'use phone number', 'use mobile', 'use phone', 'mobile number instead'
          ], ['sign up with mobile', 'sign up with phone', 'use mobile number', 'use phone number']);
          if (switchToMobileFirst) {
            log(`Clicked "${switchToMobileFirst}" to switch from email to mobile number...`);
            await page.waitForTimeout(1400);
          }
          let phoneLoc = await locateInputByMeta(page, {
            tag: 'phone',
            preferredSelectors: ['input[name="reg_email__"]', 'input[type="tel"]'],
            metaKeywords: ['mobile number or email', 'mobile number', 'phone number', 'email or mobile'],
            excludeTags: ['first', 'last', 'password'],
            allowPassword: false
          });
          if (!phoneLoc || !phoneLoc.found) {
            const switchMobile = await clickButtonByTexts(page, ['sign up with mobile number', 'use mobile number', 'sign up with phone', 'use your mobile number'], ['mobile number', 'phone number']);
            if (switchMobile) {
              log(`Clicked "${switchMobile}" to enter mobile number...`);
              await page.waitForTimeout(1600);
              phoneLoc = await locateInputByMeta(page, {
                tag: 'phone',
                preferredSelectors: ['input[name="reg_email__"]', 'input[type="tel"]'],
                metaKeywords: ['mobile number', 'phone number', 'mobile number or email'],
                excludeTags: ['first', 'last', 'password'],
                allowPassword: false
              });
            }
          }
          if (!phoneLoc || !phoneLoc.found) {
            phoneLoc = await page.evaluate(`(() => {
              const lower = (document.body?.innerText || '').toLowerCase();
              if (!lower.includes('mobile') && !lower.includes('phone')) return { found: false };
              const inputs = Array.from(document.querySelectorAll('input')).filter(el => {
                if (el.closest('[aria-hidden="true"], [hidden]')) return false;
                const t = (el.getAttribute('type') || 'text').toLowerCase();
                if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image', 'password'].includes(t)) return false;
                const r = el.getBoundingClientRect();
                return r.width > 40 && r.height > 16 && r.right > 0 && r.left < window.innerWidth;
              });
              if (inputs.length === 1) {
                inputs[0].setAttribute('data-fc-target', 'phone');
                return { found: true };
              }
              return { found: false };
            })()`).catch(() => ({ found: false }));
          }
          if (phoneLoc && phoneLoc.found) {
            log(`Fast-pasting phone: "${cleanPhone}"...`);
            phoneOk = await fillNameFieldHuman(page, 'phone', cleanPhone, { fastPaste: true });
            log(`Phone → ${phoneOk ? 'OK' : 'Field not found'}`);
            if (phoneOk) {
              phoneDone = true;
              phoneTypedThisStep = true;
            }
          }
        }

        if (!passDone && ctrl.hasPassword) {
          await page.waitForTimeout(100);
          log(randomPassword ? 'Fast-pasting unique random password...' : 'Fast-pasting configured password...');
          const passLoc = await locateInputByMeta(page, {
            tag: 'password',
            preferredSelectors: ['input[name="reg_passwd__"]', 'input[type="password"]'],
            metaKeywords: ['new password', 'password'],
            excludeTags: ['first', 'last', 'phone'],
            allowPassword: true
          });
          if (passLoc && passLoc.found) {
            passOk = await fillNameFieldHuman(page, 'password', cleanPassword, { fastPaste: true });
          }
          log(`Password → ${passOk ? 'OK' : 'Field not found'}`);
          if (passOk) passDone = true;
        }

        if (birthdayDone && genderDone && phoneDone && passDone) {
          break;
        }

        const flMid = await handleFeatureLimitScreen(page, log, { instantExit: allowFreshBrowserRetry || !parsedProxy });
        if (flMid === 'dismissed' && !featureLimitRetryUsed && !parsedProxy && !allowFreshBrowserRetry) {
          featureLimitRetryUsed = true;
          retryAfterFeatureLimit = true;
          break;
        }
        if (flMid !== 'none') {
          const isIpHit = flMid === 'ip_blocked';
          const resOutcome = await triggerFatalOrFreshRetry(
            'Signup Form',
            isIpHit
              ? 'You\'re Temporarily Blocked ("It looks like you were misusing this feature by going too fast.").'
              : 'Facebook rate limit ("We limit how often you can post, comment or do other things...") appeared during signup steps.',
            { allowRetryRateLimit: true, isIpBlock: isIpHit }
          );
          return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
        }

        const mobileErr = await page.evaluate(`(() => {
          const lower = (document.body?.innerText || '').toLowerCase();
          const m = lower.match(/(recently used[^.\\n]{0,45}|already in use[^.\\n]{0,45}|already registered[^.\\n]{0,45}|already an account[^.\\n]{0,45}|valid mobile[^.\\n]{0,45}|valid phone[^.\\n]{0,45}|invalid mobile[^.\\n]{0,45}|invalid phone[^.\\n]{0,45}|please enter a valid[^.\\n]{0,55}|not a valid[^.\\n]{0,45}|cannot create[^.\\n]{0,45}|can't create an account[^.\\n]{0,45}|unable to create[^.\\n]{0,45}|try a different number[^.\\n]{0,45}|an error occurred[^.\\n]{0,45}|something went wrong[^.\\n]{0,45}|too many attempts[^.\\n]{0,45}|please try again later[^.\\n]{0,45})/i);
          return m ? m[0].trim() : '';
        })()`).catch(() => '');
        if (mobileErr) {
          if (/email/i.test(mobileErr)) {
            const switchedFromEmail = await clickButtonByTexts(page, [
              'sign up with mobile number', 'use mobile number', 'sign up with phone', 'sign up with phone number',
              'use your mobile number', 'use phone number', 'use mobile', 'use phone', 'mobile number instead'
            ], ['mobile number', 'phone number', 'use mobile', 'use phone']);
            if (switchedFromEmail) {
              log(`🔄 Screen asked for email ("${mobileErr}") — clicked "${switchedFromEmail}" to switch to Mobile & re-enter phone...`);
              phoneDone = false;
              phoneOk = false;
              await page.waitForTimeout(1400);
              continue;
            }
          }
          const isTransientPreOtpErr = /something went wrong|an error occurred|too many attempts|please try again|unable to create|can't create/i.test(mobileErr);
          // Do NOT reject a phone number BEFORE clicking "Next" right after typing it on this step!
          const skipPreNextValidation = phoneTypedThisStep && !isTransientPreOtpErr;
          if (!skipPreNextValidation) {
            if (isTransientPreOtpErr && (allowFreshBrowserRetry || !parsedProxy)) {
              const resOutcome = await triggerFatalOrFreshRetry(
                'Signup Form',
                `Mobile signup notice ("${mobileErr}") before OTP.`,
                { allowRetryRateLimit: true }
              );
              return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
            }
            await handleFatalFailureAndClose({
              item,
              job,
              cleanPhone,
              finalName,
              uid: '',
              stage: isTransientPreOtpErr ? 'Signup Form' : 'Number Rejected',
              reason: `Mobile signup notice ("${mobileErr}") before password step.`,
              page,
              connection,
              log
            });
            page = null;
            connection = null;
            reportEntrySaved = true;
            return;
          }
        }

        let nextBtn = null;
        if (limitedMode && wizardStep > 0) {
          await page.waitForTimeout(350 + Math.floor(Math.random() * 250));
        }
        const maxNextTries = wizardStep === 0 ? 25 : 16;
        for (let t = 0; t < maxNextTries && !nextBtn; t++) {
          if (job?.controller?.signal?.aborted) throw new Error('Cancelled by user');
          if (preOtpAbortCtrl.signal.aborted) throw new Error('AUTO_PAUSE_IP_CLOSE');
          // On slow proxies, wait for next wizard screen to finish loading before pressing Next again
          if (wizardStep > 0 && t > 0 && !ctrl.hasBirthday && !ctrl.hasGender && !ctrl.hasPhone && !ctrl.hasPassword) {
            const refreshedCtrl = await detectSignupControls(page).catch(() => ({}));
            if (refreshedCtrl.hasBirthday || refreshedCtrl.hasGender || refreshedCtrl.hasPhone || refreshedCtrl.hasPassword) {
              ctrl = refreshedCtrl;
              break;
            }
          }
          nextBtn = await clickButtonByTexts(page, ['next', 'continue'], ['next', 'continue']);
          if (!nextBtn) {
            if (t === 0 || t % 3 === 0) {
              const flWait = await handleFeatureLimitScreen(page, log, { instantExit: allowFreshBrowserRetry || !parsedProxy });
              if (flWait !== 'none') {
                const isIpHit = flWait === 'ip_blocked';
                const resOutcome = await triggerFatalOrFreshRetry(
                  'Signup Form',
                  isIpHit
                    ? 'You\'re Temporarily Blocked ("It looks like you were misusing this feature by going too fast.").'
                    : 'Facebook rate limit ("We limit how often you can post, comment or do other things...") appeared waiting for Next.',
                  { allowRetryRateLimit: true, isIpBlock: isIpHit }
                );
                return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
              }
            }
            await page.waitForTimeout(450);
          }
        }
        if (wizardStep > 0 && !nextBtn && (ctrl.hasBirthday || ctrl.hasGender || ctrl.hasPhone || ctrl.hasPassword)) {
          continue;
        }
        if (!nextBtn && wizardStep === 0) {
          const stillOnName = await locateNameInputs(page);
          if (stillOnName && stillOnName.found && typeof page.keyboardPress === 'function') {
            await page.keyboardPress('Enter').catch(() => {});
            nextBtn = 'Enter';
          }
        }
        if (!nextBtn) {
          const diag = await page.evaluate(`(() => {
            const btns = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]')).slice(0, 6)
              .map(b => {
                const t = (b.innerText || b.textContent || b.value || '').trim();
                const r = b.getBoundingClientRect();
                const dis = b.disabled || b.getAttribute('aria-disabled') === 'true' ? ':dis' : '';
                return t ? (t + '@' + Math.round(r.left) + ',' + Math.round(r.width) + dis) : '';
              }).filter(Boolean);
            return { url: location.href, btns };
          })()`).catch(() => ({}));
          log(`⚠️ Wizard Next button not found on step ${wizardStep + 1} (url=${diag.url || ''}, btns=${JSON.stringify(diag.btns || [])})`);
          break;
        }
        log(`Mobile/wizard step: clicked "${nextBtn}" -> advancing...`);
        await page.waitForTimeout(1050);
        await dismissCookieBanner(page);
        if (!birthdayDone || !genderDone || !phoneDone || !passDone) {
          const waitNextDeadline = Date.now() + (limitedMode ? 12000 : 6000);
          while (Date.now() < waitNextDeadline) {
            if (job?.controller?.signal?.aborted) throw new Error('Cancelled by user');
            if (preOtpAbortCtrl.signal.aborted) throw new Error('AUTO_PAUSE_IP_CLOSE');
            const flAdv = await handleFeatureLimitScreen(page, log, { instantExit: allowFreshBrowserRetry || !parsedProxy });
            if (flAdv !== 'none') break;
            const nextCtrl = await detectSignupControls(page).catch(() => ({}));
            if (
              (!birthdayDone && nextCtrl.hasBirthday) ||
              (!genderDone && nextCtrl.hasGender) ||
              (!phoneDone && nextCtrl.hasPhone) ||
              (!passDone && nextCtrl.hasPassword)
            ) {
              break;
            }
            const nameStillPending = wizardStep === 0 ? await locateNameInputs(page).catch(() => null) : null;
            const isBusyNow = await page.evaluate(`(() => {
              const lower = (document.body?.innerText || '').toLowerCase();
              if (/name polic|title or symbol|real name|couldn't create|unable to create|an error occurred|something went wrong|recently used|already in use|valid mobile|valid phone/i.test(lower)) return false;
              if (lower.trim().length < 25) return true;
              const hasProgress = Array.from(document.querySelectorAll('[role="progressbar"], [aria-busy="true"]')).some(el => {
                const r = el.getBoundingClientRect();
                return r.width > 4 && r.height > 4 && getComputedStyle(el).display !== 'none';
              });
              if (hasProgress) return true;
              return Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]')).some(el => {
                if (!el.offsetWidth || !el.offsetHeight) return false;
                const txt = (el.innerText || el.value || '').trim().toLowerCase();
                return (txt === 'next' || txt === 'continue') && (el.disabled || el.getAttribute('aria-disabled') === 'true');
              });
            })()`).catch(() => false);
            if (!isBusyNow && (!nameStillPending || !nameStillPending.found)) break;
            await page.waitForTimeout(500);
          }
        }
      }

      if (retryAfterFeatureLimit) {
        continue;
      }

      if (cleanPhone || cleanPassword) {
        try {
          const savedProfile = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
          if (cleanPhone) savedProfile.phone = cleanPhone;
          if (cleanPassword) savedProfile.password = cleanPassword;
          fs.writeFileSync(profileFile, JSON.stringify(savedProfile, null, 2));
        } catch {}
      }

      // 11. Submit & Handle OTP Verification
      let hitCheckpointDuringSignup = false;
      let hitFormErrorDuringSignup = false;
      let hitFeatureLimitDuringSignup = false;
      let hitRateLimitDuringSignup = false;
      if (phoneOk && passOk) {
        const flBeforeSubmit = await handleFeatureLimitScreen(page, log, { instantExit: allowFreshBrowserRetry || !parsedProxy });
        if (flBeforeSubmit !== 'none') {
          const isIpHit = flBeforeSubmit === 'ip_blocked';
          const resOutcome = await triggerFatalOrFreshRetry(
            'Signup Form',
            isIpHit
              ? 'You\'re Temporarily Blocked ("It looks like you were misusing this feature by going too fast.").'
              : 'Facebook rate limit ("We limit how often you can post, comment or do other things...") appeared before Submit.',
            { allowRetryRateLimit: true, isIpBlock: isIpHit }
          );
          return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
        }
        await page.waitForTimeout(900 + Math.floor(Math.random() * 650));
        log('Clicking Submit / Sign Up button...');
        const submitBtn = await clickButtonByTexts(page, ['submit', 'sign up', 'create account', 'next', 'continue'], ['sign up', 'create account', 'submit']);
        if (submitBtn) {
          log(`Clicked "${submitBtn}". Waiting for OTP verification screen...`);
          await page.waitForTimeout(2500);
          const otpProxyJob = {
            controller: job.controller,
            preOtpSignal: preOtpAbortCtrl.signal,
            get paused() { return !!job.paused; },
            get stopRequested() { return !!job.stopRequested; },
            get _pauseWaiters() { return job._pauseWaiters; },
            autoPauseDirectNet: !parsedProxy,
            isLimitedMode: !!limitedMode,
            markPostSignup() {
              job._preOtpControllers?.delete(preOtpAbortCtrl);
              job._directIpThrottleStreak = 0;
              job._filterFailureStreak = 0;
              job.autoPausedReason = '';
            },
            allowFreshBrowserRetry: !!allowFreshBrowserRetry,
            canRetryFeatureLimit: !allowFreshBrowserRetry && !featureLimitRetryUsed && !parsedProxy,
            enableResendCode: !!limitedResendOtp,
            get pauseAfterOtp() { return !!job.payload?.pauseAfterOtp; },
            pauseForOtpConfirm(otpCode = '') {
              pauseFbCreatorJob(job.id, {
                autoReason: `OTP "${otpCode}" বসানো হয়েছে — ম্যানুয়ালি Continue দিন অথবা ▶️ Resume চাপুন!`,
                autoType: 'otp_ready'
              });
            },
            get otp() { return item.otp; },
            set otp(v) { item.otp = v; },
            get otpSubmitted() { return otpSubmitted; },
            set otpSubmitted(v) {
              otpSubmitted = !!v;
              if (otpSubmitted) {
                job._preOtpControllers?.delete(preOtpAbortCtrl);
                job._directIpThrottleStreak = 0;
                job._filterFailureStreak = 0;
                job.autoPausedReason = '';
              }
            },
            set failStage(v) { item.failStage = v; },
            get failStage() { return item.failStage; },
            set failReason(v) { item.failReason = v; },
            get failReason() { return item.failReason; },
            set hitCheckpoint(v) { hitCheckpointDuringSignup = !!v; },
            get hitCheckpoint() { return hitCheckpointDuringSignup; },
            set hitFormError(v) { hitFormErrorDuringSignup = !!v; },
            get hitFormError() { return hitFormErrorDuringSignup; },
            set hitRateLimit(v) { hitRateLimitDuringSignup = !!v; },
            get hitRateLimit() { return hitRateLimitDuringSignup; },
            set hitFeatureLimitRetry(v) { hitFeatureLimitDuringSignup = !!v; },
            get hitFeatureLimitRetry() { return hitFeatureLimitDuringSignup; }
          };
          otpFinished = await waitAndFillOtp(page, otpProxyJob, log);
          if (!otpFinished && hitFeatureLimitDuringSignup && !featureLimitRetryUsed) {
            featureLimitRetryUsed = true;
            continue;
          }
          if (!otpFinished && (hitCheckpointDuringSignup || hitFormErrorDuringSignup)) {
            const isHardReject = hitCheckpointDuringSignup || item.failStage === 'OTP Invalid / Expired' || item.failStage === 'Number Rejected';
            const resOutcome = await triggerFatalOrFreshRetry(
              hitCheckpointDuringSignup ? 'Checkpoint' : (item.failStage || 'Number Rejected'),
              item.failReason || (hitCheckpointDuringSignup
                ? 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").'
                : 'Number rejected by Facebook signup form.'),
              { allowRetryRateLimit: !isHardReject && (hitRateLimitDuringSignup || featureLimitRetryUsed) }
            );
            return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
          }
        } else {
          const flNoSubmit = await handleFeatureLimitScreen(page, log, { instantExit: allowFreshBrowserRetry || !parsedProxy });
          if (flNoSubmit !== 'none') {
            const isIpHit = flNoSubmit === 'ip_blocked';
            const resOutcome = await triggerFatalOrFreshRetry(
              'Signup Form',
              isIpHit
                ? 'You\'re Temporarily Blocked ("It looks like you were misusing this feature by going too fast.").'
                : 'Facebook rate limit ("We limit how often you can post, comment or do other things...") appeared instead of Submit.',
              { allowRetryRateLimit: true, isIpBlock: isIpHit }
            );
            return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
          }
          item.failStage = 'Signup Form';
          item.failReason = 'Could not find Submit / Sign Up button on signup page.';
          log('⚠️ Could not find Submit button automatically.');
          if ((featureLimitRetryUsed || allowFreshBrowserRetry) && cleanPhone) {
            const resOutcome = await triggerFatalOrFreshRetry(item.failStage, item.failReason, { allowRetryRateLimit: true, countDirectThrottle: false });
            return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
          }
          if (cleanPhone) {
            await handleFatalFailureAndClose({
              item,
              job,
              cleanPhone,
              finalName,
              uid: '',
              stage: item.failStage,
              reason: item.failReason,
              page,
              connection,
              log
            });
            page = null;
            connection = null;
            reportEntrySaved = true;
            return;
          }
        }
      } else {
        if ((!phoneOk && cleanPhone) || (!passOk && cleanPassword)) {
          const flStalled = await handleFeatureLimitScreen(page, log, { instantExit: allowFreshBrowserRetry || !parsedProxy });
          if (flStalled !== 'none') {
            const isIpHit = flStalled === 'ip_blocked';
            const resOutcome = await triggerFatalOrFreshRetry(
              'Signup Form',
              isIpHit
                ? 'You\'re Temporarily Blocked ("It looks like you were misusing this feature by going too fast.").'
                : 'Facebook rate limit ("We limit how often you can post, comment or do other things...") appeared during signup steps.',
              { allowRetryRateLimit: true, isIpBlock: isIpHit }
            );
            return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
          }
          item.failStage = 'Signup Form';
          item.failReason = !phoneOk
            ? 'Phone number input field was not found on signup form.'
            : 'Signup wizard stalled before password step (e.g. stuck on Phone / Gender step).';
          if (featureLimitRetryUsed || allowFreshBrowserRetry) {
            const resOutcome = await triggerFatalOrFreshRetry(item.failStage, item.failReason, { allowRetryRateLimit: true, countDirectThrottle: false });
            return (resOutcome === 'fresh_retry_rate_limit' || resOutcome === 'auto_pause_requeue') ? resOutcome : undefined;
          }
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: '',
            stage: item.failStage,
            reason: item.failReason,
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        } else if (!cleanPhone) {
          keepProfile = true;
        }
        log(`✅ Done! Filled Name "${firstName} ${lastName}", Birthday "${birthday.display}", Gender "${targetGenderLabel}"${!cleanPhone ? ' (No phone number provided — Browser left OPEN for manual entry)' : '. Browser left OPEN'}.`);
      }
      break;
    }

    // 12. Post-Login Automation: With 2FA OR Without 2FA (Optional Profile Pic + Export to Sheet)
    const shouldExport = autoExport !== false;
    const shouldRun2fa = auto2fa !== false;
    const hasPicFolder = !!(profilePicFolder && String(profilePicFolder).trim());
    const shouldUploadPic = autoProfilePic !== false && (hasPicFolder || aiPicFallback !== false);
    if (shouldExport && (otpFinished || (phoneOk && passOk))) {
      const effectiveSheetUrl = String(sheetUrl || loadSheetUrl() || '').trim();
      log(`Waiting for confirmed logged-in Facebook session before ${shouldRun2fa ? '2FA setup' : (shouldUploadPic ? 'Profile Pic & Export' : 'Sheet Export')}...`);
      const cookieWaitTimeoutMs = (!otpFinished && item.otp) ? 45000 : 120000;
      const loginInfo = await waitForLoggedInCookie(page, log, cookieWaitTimeoutMs, {
        failFastOnCheckpoint: true,
        auto2fa: shouldRun2fa
      });
      if (loginInfo.ok && loginInfo.uid) {
        const dupUidCheck = claimUniqueUidForNumber(loginInfo.uid, cleanPhone, finalName);
        if (dupUidCheck.duplicate) {
          keepProfile = false;
          if (!item._dupUidRetryDone && cleanPhone && !job.controller.signal.aborted && !job.stopRequested) {
            const altPass = resolveDuplicateUidFallbackPassword(cleanPassword, DUP_UID_FALLBACK_PASSWORD);
            item._dupUidRetryDone = true;
            item._dupUidOverridePassword = altPass;
            reportEntrySaved = true;
            log(`🔄 [Duplicate UID] Facebook logged into existing UID ${loginInfo.uid} (already used by ${dupUidCheck.existingNumber}) — closing browser "${finalName}" and retrying SAME number (${cleanPhone}) & SAME OTP (${item.otp || 'N/A'}) with alternate password "${altPass}"...`);
            await closeCreatorBrowser(page, connection, finalName).catch(() => {});
            page = null;
            connection = null;
            return 'retry_duplicate_uid_alt_pass';
          }
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: loginInfo.uid,
            cookies: loginInfo.cookies || '',
            stage: 'Duplicate UID',
            reason: `Facebook logged into existing UID ${loginInfo.uid} (already used by ${dupUidCheck.existingNumber}) — no new account created on ${cleanPhone || 'this number'}.`,
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }
        keepProfile = true;
        item.failStage = null;
        item.failReason = null;
        item.uid = loginInfo.uid;
        job.uid = loginInfo.uid;
        try {
          const confirmedProfile = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
          confirmedProfile.uid = loginInfo.uid;
          if (loginInfo.cookies) confirmedProfile.importCookie = loginInfo.cookies;
          fs.writeFileSync(profileFile, JSON.stringify(confirmedProfile, null, 2));
        } catch {}
        log(`✅ Confirmed inside Facebook (UID: ${loginInfo.uid}). Settling session before ${shouldRun2fa ? 'opening 2FA link' : (shouldUploadPic ? 'uploading Profile Pic' : 'verifying feed & Sheet Export')}...`);
        await dismissCookieBanner(page, log);
        await dismissOnboardingNux(page, log).catch(() => {});
        await clickButtonByTexts(page, ['not now'], ['not now']).catch(() => {});

        const checkLivePageCheckpoint = async () => {
          const curPage = await page.evaluate(() => ({
            url: location.href,
            lower: (document.body?.innerText || '').toLowerCase()
          }), 3500).catch(() => ({ url: '', lower: '' }));
          return isCheckpointState(curPage.url, curPage.lower);
        };

        // Always settle on Facebook home (m.facebook.com for Limited Mobile, www.facebook.com otherwise) so delayed checkpoints show up BEFORE Without 2FA / Sheet Export
        const targetHomeUrl = limitedMode ? 'https://m.facebook.com/' : 'https://www.facebook.com/';
        const curHostUrl = await page.evaluate(() => location.href).catch(() => '');
        const onExpectedFeedHost = limitedMode
          ? /\/\/(m|www|web)\.facebook\.com\/?(?:home\.php)?(?:\?|$)/i.test(curHostUrl)
          : /\/\/(www|web)\.facebook\.com\//i.test(curHostUrl);
        if (!onExpectedFeedHost || (!shouldRun2fa && !shouldUploadPic)) {
          await page.goto(targetHomeUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        }
        await page.waitForTimeout(shouldRun2fa ? 1100 : 2400);
        await dismissOnboardingNux(page, log).catch(() => {});
        if (await checkLivePageCheckpoint()) {
          keepProfile = false;
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: loginInfo.uid,
            cookies: loginInfo.cookies || '',
            stage: 'Checkpoint',
            reason: 'Account hit Facebook Checkpoint on home/feed verification — skipped Sheet export & removed profile.',
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }

        let twofaRes = {
          ok: true,
          verified: true,
          twoFactorSecret: '',
          uid: loginInfo.uid,
          cookies: loginInfo.cookies
        };
        if (shouldRun2fa) {
          try {
            twofaRes = await enableTwoFactorAndExport(page, {
              password: cleanPassword,
              log,
              signal: job.controller.signal
            });
          } catch (twofaErr) {
            if (job.controller.signal.aborted || job.stopRequested) throw twofaErr;
            log(`⚠️ 2FA step error (${twofaErr.message}) — saving confirmed account to Without 2FA & Sheet...`);
            twofaRes = {
              ok: false,
              verified: false,
              restricted: true,
              twoFactorSecret: '',
              uid: loginInfo.uid,
              cookies: loginInfo.cookies
            };
          }
          if (twofaRes && twofaRes.checkpoint) {
            keepProfile = false;
            await handleFatalFailureAndClose({
              item,
              job,
              cleanPhone,
              finalName,
              uid: twofaRes.uid || loginInfo.uid,
              stage: 'Checkpoint',
              reason: 'Account hit Facebook Checkpoint during 2FA setup.',
              page,
              connection,
              log
            });
            page = null;
            connection = null;
            reportEntrySaved = true;
            return;
          }
        } else {
          log(`⚡ Without-2FA Mode active: skipping Accounts Center 2FA — ${shouldUploadPic ? 'going directly to Profile Pic & Export' : 'saving session & closing'}...`);
        }

        let picRes = { ok: false, skipped: true };
        if (shouldUploadPic) {
          try {
            picRes = await maybeUploadProfilePicture(page, {
              uid: twofaRes.uid || loginInfo.uid,
              autoProfilePic,
              profilePicFolder,
              aiPicFallback,
              limitedMode,
              log,
              signal: job.controller.signal
            });
          } catch (picErr) {
            if (job.controller.signal.aborted || job.stopRequested) throw picErr;
            log(`⚠️ Profile Pic step error (${picErr.message}) — continuing directly to save & Sheet export...`);
            picRes = { ok: false, message: picErr.message };
          }
        } else {
          log('⏭️ Profile Pic skipped (disabled or no folder selected) — proceeding directly to save & close browser...');
        }
        if (picRes && picRes.checkpoint) {
          keepProfile = false;
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: twofaRes.uid || loginInfo.uid,
            cookies: twofaRes.cookies || loginInfo.cookies || '',
            stage: 'Checkpoint',
            reason: 'Account hit Facebook Checkpoint on profile page.',
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }

        const freshSession = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
        const finalUid = freshSession.uid || twofaRes.uid || loginInfo.uid;
        const finalCookies = freshSession.cookies || twofaRes.cookies || loginInfo.cookies;
        const finalSecret = twofaRes.twoFactorSecret || '';
        const cleanNumForSheet = cleanPhone.replace(/^\+/, '');
        if (finalUid) {
          keepProfile = true;
        }

        item.uid = finalUid;
        item.twoFactorSecret = finalSecret;
        job.uid = finalUid;
        job.twoFactorSecret = finalSecret;

        // Update profile JSON so Luminous Tech can reuse it seamlessly
        try {
          const savedProfile = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
          if (finalUid) savedProfile.uid = finalUid;
          if (cleanPhone) savedProfile.phone = cleanPhone;
          if (cleanPassword) savedProfile.password = cleanPassword;
          if (finalSecret) savedProfile.twoFactorSecret = finalSecret;
          if (finalCookies) savedProfile.importCookie = finalCookies;
          delete savedProfile.useGuestFlag;
          delete savedProfile.muteAudio;
          savedProfile.composerLogin = { state: 'logged_in', checkedAt: Date.now(), message: 'Created via FB Creator' };
          savedProfile.sheetSync = effectiveSheetUrl
            ? { status: 'in_progress', tab: '', error: 'Preparing Google Sheet sync...', updatedAt: Date.now() }
            : { status: 'none', tab: '', error: '', updatedAt: Date.now() };
          fs.writeFileSync(profileFile, JSON.stringify(savedProfile, null, 2));
        } catch {}

        // Run optional Auto Page Creation BEFORE saving/syncing Sheet so Page status is included in Sheet row
        let pageStatus = 'No Create';
        let createdPageNote = '';
        if (autoCreatePage === true) {
          const randomPageName = generateRandomPageName(firstName);
          log(`📄 Auto-Create Page enabled — creating random Page "${randomPageName}" (Digital creator)...`);
          let hitPageCheckpoint = false;
          try {
            const pageRes = await createFacebookPageOnPage(page, {
              profileName: finalName,
              pageName: randomPageName,
              category: 'Digital creator',
              onLog: (m) => log(`[Page] ${m}`),
              signal: job.controller.signal,
              skipStatusScan: true
            });
            if (pageRes && pageRes.checkpoint) {
              hitPageCheckpoint = true;
            } else if (pageRes && pageRes.success) {
              item.createdPageName = pageRes.pageName;
              pageStatus = `Created (${pageRes.pageName})`;
              createdPageNote = `Page "${pageRes.pageName}" created`;
              log(`✅ Auto-created Page "${pageRes.pageName}" (ID: ${pageRes.pageId || 'created'})!`);
              try {
                const updatedProf = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
                updatedProf.createdPage = {
                  pageName: pageRes.pageName,
                  pageId: pageRes.pageId || 'created',
                  category: pageRes.category || 'Digital creator',
                  createdAt: Date.now()
                };
                fs.writeFileSync(profileFile, JSON.stringify(updatedProf, null, 2));
              } catch {}
            } else {
              pageStatus = 'No Create';
              createdPageNote = 'Page: No Create';
            }
          } catch (pgErr) {
            const curAfterPg = await page.evaluate(() => ({
              url: location.href,
              lower: (document.body?.innerText || '').toLowerCase()
            }), 3500).catch(() => ({ url: '', lower: '' }));
            if (isCheckpointState(curAfterPg.url, curAfterPg.lower) || /checkpoint|suspended|locked/i.test(String(pgErr.message || ''))) {
              hitPageCheckpoint = true;
            } else {
              pageStatus = 'No Create';
              createdPageNote = `Page: No Create (${pgErr.message})`;
              log(`⚠️ Auto-Create Page failed (${pgErr.message}) — setting Page status to "No Create" & syncing to Sheet...`);
            }
          }

          if (hitPageCheckpoint) {
            keepProfile = false;
            await handleFatalFailureAndClose({
              item,
              job,
              cleanPhone,
              finalName,
              uid: finalUid,
              cookies: finalCookies || '',
              stage: 'Checkpoint',
              reason: 'Account hit Facebook Checkpoint during Page creation — skipping Sheet sync & removing profile.',
              page,
              connection,
              log
            });
            page = null;
            connection = null;
            reportEntrySaved = true;
            return;
          }
        }

        // Final safety check before saving locally or syncing to Without 2FA / Create ID Sheet
        await page.waitForTimeout(700);
        if (await checkLivePageCheckpoint()) {
          keepProfile = false;
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: finalUid,
            cookies: finalCookies || '',
            stage: 'Checkpoint',
            reason: 'Account hit Facebook Checkpoint right before export — skipped Without 2FA / Create ID & removed profile.',
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }

        // Save locally (data/created-accounts.csv) & sync to Live Google Sheet
        const record = {
          number: cleanNumForSheet,
          uid: finalUid,
          pass: cleanPassword,
          twoFactor: finalSecret,
          mode: shouldRun2fa && finalSecret ? 'with_2fa' : 'no_2fa',
          cookies: finalCookies,
          profileName: finalName,
          page: pageStatus
        };
        const localSaved = saveAccountLocally(record);
        log(`💾 Saved locally to ${path.basename(localSaved.csvPath)} (Number | UID | Pass | 2FA | Cookies | Page: ${pageStatus})`);

        if (effectiveSheetUrl) {
          log('📤 Syncing account row to Live Google Sheet...');
          const sheetRes = await pushToLiveSheet(effectiveSheetUrl, record);
          if (sheetRes.ok) {
            item.sheetSynced = true;
            log(`✅ Live Google Sheet updated [${sheetRes.tab || (record.mode === 'no_2fa' ? 'Without 2FA' : 'Create ID')}]! (UID: ${finalUid}, 2FA: ${finalSecret || 'N/A'}, Page: ${pageStatus})`);
          } else {
            log(`⚠️ Live Sheet sync error: ${sheetRes.message} (saved locally — Auto-Sync will retry)`);
          }
        } else {
          log('ℹ️ Live Sheet URL not set — saved to local CSV only.');
        }

        const issueNotes = [];
        if (shouldRun2fa && (!finalSecret || !twofaRes.verified)) {
          issueNotes.push(twofaRes.restricted ? '2FA blocked by Meta on new session (saved to Without 2FA)' : '2FA incomplete');
        }
        if (autoProfilePic && picRes && !picRes.skipped && !picRes.ok) {
          issueNotes.push(`Profile pic: ${picRes.message || 'not uploaded'}`);
        }

        const picSummaryLabel = picRes && !picRes.skipped && picRes.ok ? 'Profile Pic uploaded' : 'Profile Pic skipped';
        const baseSuccessReason = shouldRun2fa
          ? `Account created, 2FA verified (${finalSecret}), ${picSummaryLabel}${createdPageNote ? `, ${createdPageNote}` : ''} & saved cleanly.`
          : `Account created (UID ${finalUid}), ${picSummaryLabel} (Without 2FA)${createdPageNote ? `, ${createdPageNote}` : ''} & saved cleanly.`;
        const stickyProxyStr = (stickySessionsEnabled && activeItemProxy) ? formatProxyString(activeItemProxy) : '';
        saveCreatorReportEntry({
          number: cleanNumForSheet || cleanPhone,
          otp: item.otp,
          femaleName: item.femaleName,
          profileName: finalName,
          uid: finalUid,
          pass: String(cleanPassword || item.password || '').trim(),
          twoFactor: finalSecret,
          goodProxyString: stickyProxyStr,
          proxyIp: resolvedProxyIp,
          status: issueNotes.length ? 'partial' : 'success',
          stage: issueNotes.length ? (shouldRun2fa ? '2FA / Profile Pic' : 'Profile Pic') : (shouldRun2fa ? 'Complete' : 'Complete (No 2FA)'),
          reason: issueNotes.length
            ? `Account created (UID ${finalUid}), note: ${issueNotes.join('; ')}${createdPageNote ? `; ${createdPageNote}` : ''}`
            : baseSuccessReason
        });
        reportEntrySaved = true;

        const twofaHandled = !shouldRun2fa || twofaRes.verified || twofaRes.restricted;
        const onlyRestricted2fa = shouldRun2fa && twofaRes.restricted;
        if (!issueNotes.length || twofaHandled) {
          const picNote = (autoProfilePic && picRes && !picRes.skipped && !picRes.ok)
            ? ` (${picRes.message || 'Profile pic skipped'})`
            : '';
          const doneLabel = shouldRun2fa
            ? (onlyRestricted2fa
                ? 'Account saved to Without 2FA (Meta blocked 2FA on new session)'
                : (picRes?.skipped || !picRes?.ok ? '2FA & Export' : 'Profile pic & 2FA'))
            : (picRes?.skipped || !picRes?.ok ? 'Account & Export (No 2FA)' : 'Profile pic & Export (No 2FA)');
          log(`🔒 ${doneLabel}${picNote}${item.createdPageName ? ` + Page "${item.createdPageName}"` : ''} finished cleanly — closing browser "${finalName}"...`);
          await closeCreatorBrowser(page, connection, finalName);
          page = null;
          connection = null;
        } else {
          log(`ℹ️ Leaving browser "${finalName}" open for inspection (${issueNotes.join('; ')}).`);
        }
      } else {
        if (loginInfo.lastState === 'checkpoint') {
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: loginInfo.uid || '',
            cookies: loginInfo.cookies || '',
            stage: 'Checkpoint',
            reason: 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").',
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }

        const failReasonByState = {
          confirmemail: 'Stuck on confirmemail.php — number/OTP confirmation did not succeed.',
          reg_or_login: item.failReason || 'Stuck on signup/login page — Facebook did not accept account creation.',
          no_cookie: item.failReason || 'No logged-in c_user cookie received (number rejected or checkpoint).'
        };
        const exactReason = failReasonByState[loginInfo.lastState] || item.failReason || 'Account login could not be confirmed.';
        item.failStage = item.failStage || 'Account Confirmation';
        item.failReason = exactReason;
        log(`⚠️ ${exactReason} (Closing & removing uncreated profile "${finalName}")`);

        await saveAndSyncCreatorReport(sheetUrl, {
          number: cleanPhone.replace(/^\+/, ''),
          otp: item.otp,
          femaleName: item.femaleName,
          profileName: finalName,
          uid: loginInfo.uid || '',
          pass: String(cleanPassword || item.password || '').trim(),
          status: 'failed',
          stage: item.failStage,
          reason: exactReason
        }, log);
        reportEntrySaved = true;
        item.state = 'failed';
        item.error = exactReason;
        job.failed++;
        return;
      }
    } else if (otpFinished) {
      keepProfile = true;
    }

    if (!reportEntrySaved && cleanPhone) {
      await saveAndSyncCreatorReport(sheetUrl, {
        number: cleanPhone.replace(/^\+/, ''),
        otp: item.otp,
        femaleName: item.femaleName,
        profileName: finalName,
        uid: item.uid || '',
        pass: String(cleanPassword || item.password || '').trim(),
        twoFactor: item.twoFactorSecret || '',
        status: item.failReason ? 'failed' : 'partial',
        stage: item.failStage || 'Browser Open',
        reason: item.failReason || 'Stopped before OTP / 2FA completion.'
      }, log);
    }

    item.state = 'completed';
    job.completed++;
    job._directIpThrottleStreak = 0;
  job._filterFailureStreak = 0;
    job.autoPausedReason = '';
  } catch (err) {
    if ((err.message === 'AUTO_PAUSE_IP_CLOSE' || preOtpAbortCtrl.signal.aborted) && !otpSubmitted && !item.uid && !job.controller.signal.aborted && !job.stopRequested) {
      log(`⏸️ [Auto-Pause Close] Closing browser "${finalName}" & returning unused number "${cleanPhone}" to queue...`);
      await closeCreatorBrowser(page, connection, finalName).catch(() => {});
      page = null;
      connection = null;
      reportEntrySaved = true;
      return 'auto_pause_requeue';
    }
    const isAutoPauseClose = err.message === 'AUTO_PAUSE_IP_CLOSE' || preOtpAbortCtrl.signal.aborted;
    const isCancel = job.controller.signal.aborted || job.stopRequested || /cancelled/i.test(err.message) || isAutoPauseClose;
    if (!isCancel && !otpSubmitted && !item.uid && allowFreshBrowserRetry && /proxy|tunnel|ERR_|timed out|First name|Last name|signup|CDP/i.test(String(err?.message || ''))) {
      log(`🔄 Pre-OTP error (${err.message}) — OTP unused! Closing browser "${finalName}" and retrying with NEW IP + NEW name (${preOtpRetryCount + 1}/${maxPreOtpRetries})...`);
      await closeCreatorBrowser(page, connection, finalName).catch(() => {});
      page = null;
      connection = null;
      return 'fresh_retry_rate_limit';
    }
    if (isAutoPauseClose) {
      log(`⏹️ [Auto-Pause → Cancelled] Closed browser "${finalName}" cleanly (${cleanPhone} unused).`);
      item.state = 'cancelled';
      item.error = 'Cancelled during Auto-Pause IP cooldown (number unused).';
    } else {
      log(`❌ Error: ${err.message}`);
      item.state = isCancel ? 'cancelled' : 'failed';
      item.error = err.message;
      if (!isCancel) job.failed++;

      await saveAndSyncCreatorReport(job?.payload?.sheetUrl, {
        number: String(item.phone || '').replace(/^\+/, ''),
        otp: item.otp,
        femaleName: item.femaleName,
        profileName: item.profileName || '',
        uid: item.uid || '',
        twoFactor: item.twoFactorSecret || '',
        status: isCancel ? 'cancelled' : 'failed',
        stage: item.failStage || (/proxy|tunnel/i.test(err.message) ? 'Proxy / Network' : (/signup|first name|last name/i.test(err.message) ? 'Signup Form' : 'Execution')),
        reason: item.failReason || err.message
      }, log);
    }
  } finally {
    job._preOtpControllers?.delete(preOtpAbortCtrl);
    try { page?.session?.close?.(); } catch {}
    try { connection?.browser?.session?.close?.(); } catch {}
    if (finalName) {
      activeCreatorProfiles.delete(finalName);
      if (!keepProfile) {
        item.profileName = null;
        if (job.profileName === finalName) job.profileName = null;
        await closeCreatorBrowser(null, null, finalName).catch(() => {});
        await deleteCreatorProfile(finalName, log);
      }
    }
  }
}

async function runSingleLoginConfirmItem(job, item, parsedProxy, {
  slotIndex = 0,
  parallelSlots = 1,
  stickySessionsEnabled = false,
  allowFreshBrowserRetry = false,
  preOtpRetryCount = 0,
  maxPreOtpRetries = 1,
  proxyIndex = 0,
  poolSize = 0
} = {}) {
  const {
    platform = 'Windows',
    browserProfileMode = 'guest',
    alwaysRandomUa = true,
    customUserAgent = '',
    folder = 'General',
    auto2fa = true,
    autoExport = true,
    autoProfilePic = false,
    profilePicFolder = '',
    aiPicFallback = true,
    autoCreatePage = false,
    sheetUrl = '',
    screenBounds = null,
    password = '',
    loginPassword = ''
  } = job.payload || {};

  const prefix = job.total > 1 ? `[#${item.index}] ` : '';
  const log = (msg) => logJob(job, `${prefix}${msg}`);
  const rawCleanPhone = String(item.phone || '').trim();
  const cleanPhone = (!rawCleanPhone.includes('@') && /^\d{11,15}$/.test(rawCleanPhone) && !/^0\d{10}$/.test(rawCleanPhone))
    ? ('+' + rawCleanPhone)
    : rawCleanPhone;
  const cleanNumForSheet = cleanPhone.replace(/^\+/, '');
  const cleanOtp = String(item.otp || '').trim();
  const effectivePass = String(item.pass || loginPassword || password || 'Jahid@7').trim();
  if (effectivePass) item.password = effectivePass;

  let connection = null;
  let page = null;
  let finalName = null;
  let keepProfile = false;
  let otpSubmitted = false;
  let activeItemProxy = null;
  let resolvedProxyIp = '';
  let reportEntrySaved = false;
  const preOtpAbortCtrl = new AbortController();
  if (!job._preOtpControllers) job._preOtpControllers = new Set();
  job._preOtpControllers.add(preOtpAbortCtrl);

  try {
    item.state = 'running';
    if (!cleanPhone) throw new Error('No phone number provided for Login & Confirm.');

    const targetPlatform = ['Windows', 'macOS', 'Linux'].includes(platform) ? platform : 'Windows';
    const inferredProxyGeo = parsedProxy ? inferCountryFromProxy(parsedProxy.raw || parsedProxy.username || parsedProxy.host || job.payload?.proxyString || '') : null;
    const matchedLocale = (inferredProxyGeo?.locale && /^en-(GB|US|AU|CA|IE|NZ)$/i.test(inferredProxyGeo.locale))
      ? inferredProxyGeo.locale
      : 'en-US';
    const useGuestBrowser = browserProfileMode !== 'fresh';
    const profile = generateRandomProfile({ platforms: [targetPlatform], locale: matchedLocale });
    profile.locale = matchedLocale;
    profile.nativeGuestMode = true;
    profile.useGuestFlag = useGuestBrowser;
    profile.hardwareAcceleration = 'default';
    profile.webgpu = 'on';
    profile.tlsFeaturesDisabled = false;
    profile.canvas = { mode: 'real' };
    profile.audioContext = { mode: 'real' };
    profile.clientRects = { mode: 'real' };
    profile.webrtc = parsedProxy ? 'proxy-udp' : 'real';

    if (targetPlatform === 'Windows') {
      const detected = detectInstalledChromeVersion();
      profile.userAgent = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${detected.full} Safari/537.36`;
      profile.skipUserAgentFlag = true;
      profile.skipCdpUaOverride = true;
    } else if (alwaysRandomUa !== false || !customUserAgent.trim() || job.total > 1) {
      profile.userAgent = generateRandomUserAgent(targetPlatform, { slotIndex });
      profile.skipUserAgentFlag = true;
    } else {
      profile.userAgent = customUserAgent.trim();
    }
    item.userAgent = profile.userAgent;
    job.userAgent = profile.userAgent;
    log(`🔐 Login & Confirm Mode — UA (${targetPlatform}): ${profile.userAgent}`);

    profile.folder = (typeof folder === 'string' && folder.trim()) ? folder.trim() : 'General';
    const itemProxy = (parsedProxy && stickySessionsEnabled)
      ? applyProxyStickySession(parsedProxy, `fblg${item.index}x${crypto.randomBytes(3).toString('hex')}`)
      : parsedProxy;
    activeItemProxy = itemProxy;
    if (itemProxy) {
      profile.proxy = itemProxy;
      if (profile.webrtc === 'real') profile.webrtc = 'proxy-udp';
      if (poolSize > 1) {
        log(`🌐 Using Proxy [${proxyIndex}/${poolSize}]: ${itemProxy.scheme}://${itemProxy.host}:${itemProxy.port}`);
      }
      if (stickySessionsEnabled && itemProxy.username && itemProxy.username !== parsedProxy?.username) {
        log(`🔒 Dedicated Sticky Proxy Session: ${itemProxy.username}`);
      }
    }

    const profilesDir = path.join(storageRoot, 'profiles');
    fs.mkdirSync(profilesDir, { recursive: true });
    const existingNames = new Set(listProfiles());
    const baseName = `fb-create-${crypto.randomBytes(3).toString('hex')}`;
    finalName = baseName;
    let idx = 2;
    while (existingNames.has(finalName)) finalName = `${baseName}-${idx++}`;
    profile.name = finalName;
    profile.createdAt = new Date().toISOString();
    profile.phone = cleanPhone;
    profile.password = effectivePass;
    numberNewProfile(profile, profilesDir);
    activeCreatorProfiles.add(finalName);
    const profileFile = path.join(profilesDir, finalName + '.json');
    fs.writeFileSync(profileFile, JSON.stringify(profile, null, 2));
    item.profileName = finalName;
    job.profileName = finalName;

    const tileBounds = computeParallelWindowBounds(slotIndex, parallelSlots, screenBounds, { mobileCompact: false });
    await waitIfPaused(job);
    if (job.controller.signal.aborted || job.stopRequested) throw new Error('Cancelled by user');

    const FB_LOGIN_URL = 'https://www.facebook.com/login/';
    log(`🚀 Launching Chrome → ${FB_LOGIN_URL} (${cleanPhone} · Pass: ${effectivePass}${cleanOtp ? ` · OTP: ${cleanOtp}` : ''})...`);
    await startProfile(finalName, tileBounds
      ? {
          startMaximized: false,
          ephemeralDebugPort: true,
          windowOverride: { width: tileBounds.width, height: tileBounds.height },
          windowPosition: { x: tileBounds.x, y: tileBounds.y },
          openUrl: FB_LOGIN_URL
        }
      : { startMaximized: true, openUrl: FB_LOGIN_URL }
    );
    if (job.controller.signal.aborted) throw new Error('Cancelled by user');

    const session = getSession(finalName);
    if (!session || !session.cdpPort) throw new Error('Browser launched but CDP port unavailable');
    if (itemProxy) {
      inspectProxyLocation(itemProxy).then((loc) => {
        if (loc?.ok && loc.ip) resolvedProxyIp = loc.ip;
      }).catch(() => {});
    }

    connection = await connectOverCDP(session.cdpPort);
    page = attachPauseGateToPage(connection.page || await connection.context.newPage(), job, preOtpAbortCtrl.signal);
    await page.session?.send('Page.enable', {}, 3000).catch(() => {});
    await page.forceActive().catch(() => {});
    if (tileBounds && typeof page.setWindowBounds === 'function') {
      await page.setWindowBounds({ left: tileBounds.x, top: tileBounds.y, width: tileBounds.width, height: tileBounds.height, windowState: 'normal' }).catch(() => {});
    }

    // Wait up to 60s for login inputs
    const clickAllowAllCookiesModal = async () => {
      const ckTarget = await page.evaluate(() => {
        const txtAll = (document.body?.innerText || '').toLowerCase();
        if (!txtAll.includes('allow the use of cookies')) return null;
        const btns = Array.from(document.querySelectorAll('button, [role="button"], a, div[tabindex="0"]'));
        const hits = [];
        for (const el of btns) {
          if (!el.offsetWidth || !el.offsetHeight) continue;
          const t = (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
          if (t === 'allow all cookies' || t.includes('allow all cookies')) {
            const r = el.getBoundingClientRect();
            hits.push({ el, x: r.left + r.width / 2, y: r.top + r.height / 2, area: r.width * r.height });
          }
        }
        if (!hits.length) return null;
        hits.sort((a, b) => a.area - b.area);
        hits[0].el.setAttribute('data-fc-allowck', '1');
        return { x: hits[0].x, y: hits[0].y };
      }, 3000).catch(() => null);
      if (ckTarget) {
        await page.mouseClick(ckTarget.x, ckTarget.y);
        await page.waitForTimeout(250);
        await page.evaluate(() => document.querySelector('[data-fc-allowck="1"]')?.click?.(), 2000).catch(() => {});
        log('🍪 Clicked "Allow all cookies" on Facebook cookie popup...');
        await page.waitForTimeout(900);
        return true;
      }
      return false;
    };

    let formBoxes = null;
    const formDeadline = Date.now() + 60000;
    while (Date.now() < formDeadline) {
      if (job.controller.signal.aborted || job.stopRequested) throw new Error('Cancelled by user');
      if (preOtpAbortCtrl.signal.aborted) throw new Error('AUTO_PAUSE_IP_CLOSE');
      await clickAllowAllCookiesModal();
      const errCode = await page.evaluate(() => {
        if (!location.href.startsWith('chrome-error://')) return null;
        const m = (document.body?.innerText || '').match(/ERR_[A-Z0-9_]+/);
        return m ? m[0] : 'CHROME_NETWORK_ERROR';
      }, 2500).catch(() => null);
      if (errCode) throw new Error(`Network/Proxy error (${errCode}) on facebook.com/login/`);

      const hasInputs = await page.evaluate(() => {
        const e = document.querySelector('input[name="email"], #email, input[type="text"]');
        const p = document.querySelector('input[name="pass"], #pass, input[type="password"]');
        return !!(e && p && e.offsetWidth > 20 && p.offsetWidth > 20);
      }, 3000).catch(() => false);
      if (hasInputs) {
        await page.waitForTimeout(1400);
        formBoxes = await page.evaluate(() => {
          const e = document.querySelector('input[name="email"], #email, input[type="text"]');
          const p = document.querySelector('input[name="pass"], #pass, input[type="password"]');
          const all = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"], div[aria-label="Log in"], div[aria-label="Log In"]'));
          const hits = [];
          for (const el of all) {
            const r = el.getBoundingClientRect();
            if (r.width < 30 || r.height < 20 || r.y < 0 || r.y > window.innerHeight) continue;
            const txt = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
            if (txt === 'log in' || txt === 'login' || el.name === 'login' || el.id === 'loginbutton') {
              hits.push({ el, dis: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'), x: r.left + r.width / 2, y: r.top + r.height / 2, area: r.width * r.height });
            }
          }
          hits.sort((a, b) => (a.dis === b.dis ? b.area - a.area : (a.dis ? 1 : -1)));
          const b = hits[0];
          if (b) b.el.setAttribute('data-fc-loginbtn', '1');
          const er = e?.getBoundingClientRect();
          const pr = p?.getBoundingClientRect();
          return {
            email: er ? { x: er.left + er.width / 2, y: er.top + er.height / 2 } : null,
            pass: pr ? { x: pr.left + pr.width / 2, y: pr.top + pr.height / 2 } : null,
            btn: b ? { x: b.x, y: b.y } : null
          };
        }, 3000).catch(() => null);
        if (formBoxes?.email && formBoxes?.pass && formBoxes?.btn) break;
      }
      await page.waitForTimeout(900);
    }

    if (!formBoxes?.email || !formBoxes?.pass || !formBoxes?.btn) {
      throw new Error('Timed out waiting for Facebook login inputs on facebook.com/login/.');
    }

    const typeReactFieldSafely = async (selector, _unusedPt, val) => {
      // Uses React's _valueTracker + HTMLInputElement setter + InputEvent so parallel Chrome windows never depend on OS foreground focus or suffer duplicate typing.
      const res = await page.evaluate(`((sel, nextVal) => {
        const el = document.querySelector(sel);
        if (!el) return { ok: false, val: '' };
        el.scrollIntoView({ block: 'center' });
        el.focus();
        const tracker = el._valueTracker;
        if (tracker && typeof tracker.setValue === 'function') tracker.setValue('__force_diff__');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(el, nextVal);
        else el.value = nextVal;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: nextVal }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        const r = el.getBoundingClientRect();
        return { ok: el.value === nextVal, val: el.value, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })(${JSON.stringify(selector)}, ${JSON.stringify(val)})`, 3000).catch(() => ({ ok: false, val: '' }));
      if (res?.ok) return true;
      if (res?.x && res?.y) {
        await page.mouseClick(res.x, res.y);
        await page.waitForTimeout(80);
        await page.keyboardType(val, 8);
        await page.waitForTimeout(140);
      }
      const finalVal = await page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.value || ''`, 2000).catch(() => '');
      return finalVal === val;
    };

    log(`🔐 Login form ready — filling Number "${cleanPhone}" & Password ("${effectivePass}") → clicking "Log in"...`);
    await typeReactFieldSafely('input[name="email"], #email, input[type="text"]', formBoxes.email, cleanPhone);
    await page.waitForTimeout(140);
    await typeReactFieldSafely('input[name="pass"], #pass, input[type="password"]', formBoxes.pass, effectivePass);
    await page.waitForTimeout(220);
    await page.mouseClick(formBoxes.btn.x, formBoxes.btn.y);
    log('👆 Clicked "Log in" — waiting for cookie popup / confirmation screen...');

    // Wait for confirmemail.php / logged-in feed / checkpoint / error
    let otpEntered = false;
    let loggedInOk = false;
    let lastLoggedRoute = '';
    let loginRetriedAt = Date.now();
    let loginRetryDone = false;
    const postLoginDeadline = Date.now() + 75000;
    while (Date.now() < postLoginDeadline) {
      if (job.controller.signal.aborted || job.stopRequested) throw new Error('Cancelled by user');
      if (preOtpAbortCtrl.signal.aborted) throw new Error('AUTO_PAUSE_IP_CLOSE');
      await page.waitForTimeout(1400);
      await clickAllowAllCookiesModal();

      const snap = await page.evaluate(() => {
        const u = location.href;
        const body = document.body?.innerText || '';
        const lower = body.toLowerCase();
        const emailVal = document.querySelector('input[name="email"], #email, input[type="text"]')?.value || '';
        const passVal = document.querySelector('input[name="pass"], #pass, input[type="password"]')?.value || '';
        const codeInp = Array.from(document.querySelectorAll('input')).find(el => {
          if (!el.offsetWidth || !el.offsetHeight) return false;
          const t = (el.getAttribute('type') || 'text').toLowerCase();
          if (['hidden', 'submit', 'button', 'checkbox', 'radio'].includes(t)) return false;
          const meta = [el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' ').toLowerCase();
          return el.name === 'code' || el.name === 'n' || /code|otp|confirm/i.test(meta) || (/confirmemail|\/confirm/i.test(location.href) && t !== 'password');
        });
        let rc = null;
        if (codeInp) {
          codeInp.setAttribute('data-fc-otpinput', '1');
          const r = codeInp.getBoundingClientRect();
          rc = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        const contBtn = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]')).find(b => {
          if (!b.offsetWidth || !b.offsetHeight) return false;
          if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
          const t = (b.innerText || b.value || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
          return ['continue', 'confirm', 'submit', 'next'].includes(t);
        });
        let brc = null;
        if (contBtn) {
          contBtn.setAttribute('data-fc-otpcont', '1');
          const r = contBtn.getBoundingClientRect();
          brc = { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (contBtn.innerText || contBtn.value || '').trim() };
        }
        const loginBtn = Array.from(document.querySelectorAll('button, [role="button"], div[aria-label="Log in"], div[aria-label="Log In"]')).find(b => {
          const r = b.getBoundingClientRect();
          if (r.width < 30 || r.height < 20) return false;
          const t = (b.innerText || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
          return t === 'log in' || t === 'login';
        });
        const lbr = loginBtn ? loginBtn.getBoundingClientRect() : null;
        return {
          u,
          body: body.replace(/\s+/g, ' ').trim(),
          lower,
          emailVal,
          passVal,
          rc,
          brc,
          loginBtnPt: lbr ? { x: lbr.left + lbr.width / 2, y: lbr.top + lbr.height / 2 } : null
        };
      }, 4000).catch(() => null);

      const cRes = await page.session.send('Network.getCookies', {}, 3000).catch(() => ({ cookies: [] }));
      const fbCk = (cRes.cookies || []).filter(c => c.domain && c.domain.includes('facebook.com'));
      const cUser = fbCk.find(c => c.name === 'c_user')?.value || '';
      const xs = fbCk.find(c => c.name === 'xs')?.value || '';
      const cp = fbCk.find(c => c.name === 'checkpoint')?.value || '';
      const cookieStr = fbCk.length ? (fbCk.map(c => `${c.name}=${c.value}`).join('; ') + ';') : '';

      if (!snap) continue;
      const normLower = snap.lower.replace(/[\u2018\u2019]/g, "'");
      const routeShort = String(snap.u || '').split('?')[0];
      if (routeShort && routeShort !== lastLoggedRoute && !/\/login\/?$/i.test(routeShort)) {
        lastLoggedRoute = routeShort;
        log(`📍 Page navigated → ${routeShort}${cUser ? ` (UID: ${cUser})` : ''}`);
      }

      if (cp || isCheckpointState(snap.u, normLower)) {
        keepProfile = false;
        await handleFatalFailureAndClose({
          item,
          job,
          cleanPhone,
          finalName,
          uid: cUser,
          cookies: cookieStr,
          stage: 'Checkpoint',
          reason: 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").',
          page,
          connection,
          log
        });
        page = null;
        connection = null;
        reportEntrySaved = true;
        return;
      }

      const hasLoginErr = !otpEntered && /isn't connected to an account|not connected to an account|wrong credentials|password that you've entered is incorrect|the password that you've entered is incorrect|incorrect password|doesn't match any account|find your account and log in|please enter your password/i.test(normLower);
      if (hasLoginErr) {
        await handleFatalFailureAndClose({
          item,
          job,
          cleanPhone,
          finalName,
          uid: cUser,
          cookies: cookieStr,
          stage: 'Login Failed',
          reason: 'Incorrect phone number / password or account not found on Facebook login.',
          page,
          connection,
          log
        });
        page = null;
        connection = null;
        reportEntrySaved = true;
        return;
      }

      if (!otpEntered && !loginRetryDone && Date.now() - loginRetriedAt > 14000 && /\/login\/?$/i.test(routeShort) && snap.loginBtnPt) {
        loginRetryDone = true;
        log('🔄 Still on login page after 14s — verifying fields & re-clicking "Log in"...');
        if (snap.emailVal !== cleanPhone) {
          await typeReactFieldSafely('input[name="email"], #email, input[type="text"]', formBoxes.email, cleanPhone);
        }
        if (snap.passVal !== effectivePass) {
          await typeReactFieldSafely('input[name="pass"], #pass, input[type="password"]', formBoxes.pass, effectivePass);
        }
        await page.waitForTimeout(180);
        await page.mouseClick(snap.loginBtnPt.x, snap.loginBtnPt.y);
        continue;
      }

      if (!otpEntered && snap.rc && (normLower.includes('confirmation code') || normLower.includes('confirm your') || normLower.includes('enter the') || /confirmemail|\/confirm/i.test(snap.u))) {
        if (!cleanOtp) {
          throw new Error('Reached confirmemail.php OTP screen, but no OTP was provided for this number.');
        }
        log(`🔢 Confirmation screen loaded (UID: ${cUser || 'N/A'}) — typing OTP "${cleanOtp}"...`);
        await typeReactFieldSafely('[data-fc-otpinput="1"]', snap.rc, cleanOtp);
        await page.waitForTimeout(250);
        otpSubmitted = true;

        if (job.payload?.pauseAfterOtp === true) {
          pauseFbCreatorJob(job.id, {
            autoReason: `OTP "${cleanOtp}" বসানো হয়েছে — Continue দিন অথবা ▶️ Resume চাপুন!`,
            autoType: 'otp_ready'
          });
          await waitIfPaused(job);
          if (job.stopRequested || job.controller.signal.aborted) throw new Error('Cancelled by user');
        }

        if (snap.brc) {
          await page.mouseClick(snap.brc.x, snap.brc.y);
          log(`✅ Clicked "${snap.brc.text}" — waiting for Facebook confirmation result...`);
        } else {
          await page.keyboardPress('Enter').catch(() => {});
          log('⏳ Pressed Enter on OTP — waiting for Facebook confirmation result...');
        }
        otpEntered = true;
        continue;
      }

      if (otpEntered && (snap.lower.includes('is invalid') || snap.lower.includes('has expired') || snap.lower.includes('incorrect code') || snap.lower.includes("doesn't match") || snap.lower.includes('does not match'))) {
        await handleFatalFailureAndClose({
          item,
          job,
          cleanPhone,
          finalName,
          uid: cUser,
          cookies: cookieStr,
          stage: 'OTP Invalid / Expired',
          reason: `OTP "${cleanOtp}" is invalid, incorrect, or has expired.`,
          page,
          connection,
          log
        });
        page = null;
        connection = null;
        reportEntrySaved = true;
        return;
      }

      if (cUser && xs && !/\/login|confirmemail|checkpoint/i.test(snap.u) && snap.body.length > 15) {
        loggedInOk = true;
        break;
      }
    }

    if (!loggedInOk) {
      const finCk = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
      await handleFatalFailureAndClose({
        item,
        job,
        cleanPhone,
        finalName,
        uid: finCk.uid || '',
        cookies: finCk.cookies || '',
        stage: otpEntered ? 'OTP Verification' : 'Login Timeout',
        reason: otpEntered
          ? 'Stuck on confirmemail.php — number/OTP confirmation did not succeed.'
          : 'Timed out waiting on facebook.com/login/.',
        page,
        connection,
        log
      });
      page = null;
      connection = null;
      reportEntrySaved = true;
      return;
    }

    // Confirmed & logged in! Run standard post-login Verification + 2FA/Pic/Page + Sheet Export
    const shouldExport = autoExport !== false;
    const shouldRun2fa = auto2fa !== false;
    const hasPicFolder = !!(profilePicFolder && String(profilePicFolder).trim());
    const shouldUploadPic = autoProfilePic !== false && (hasPicFolder || aiPicFallback !== false);

    if (shouldExport) {
      const effectiveSheetUrl = String(sheetUrl || loadSheetUrl() || '').trim();
      const loginInfo = await waitForLoggedInCookie(page, log, 60000, {
        failFastOnCheckpoint: true,
        auto2fa: shouldRun2fa
      });
      if (!loginInfo.ok || !loginInfo.uid) {
        if (loginInfo.lastState === 'checkpoint') {
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: loginInfo.uid || '',
            cookies: loginInfo.cookies || '',
            stage: 'Checkpoint',
            reason: 'Account blocked by Facebook Checkpoint ("Confirm you\'re human").',
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }
        throw new Error('Account session could not be confirmed after login.');
      }

      const dupLoginCheck = claimUniqueUidForNumber(loginInfo.uid, cleanPhone, finalName);
      if (dupLoginCheck.duplicate) {
        keepProfile = false;
        await handleFatalFailureAndClose({
          item,
          job,
          cleanPhone,
          finalName,
          uid: loginInfo.uid,
          cookies: loginInfo.cookies || '',
          stage: 'Duplicate UID',
          reason: `Account UID ${loginInfo.uid} already exists on number ${dupLoginCheck.existingNumber} — skipped overwriting existing record.`,
          page,
          connection,
          log
        });
        page = null;
        connection = null;
        reportEntrySaved = true;
        return;
      }

      keepProfile = true;
      item.uid = loginInfo.uid;
      job.uid = loginInfo.uid;
      log(`✅ Logged in & confirmed inside Facebook (UID: ${loginInfo.uid})!`);
      await dismissCookieBanner(page, log);
      await dismissOnboardingNux(page, log).catch(() => {});
      await clickButtonByTexts(page, ['not now'], ['not now']).catch(() => {});

      const checkLivePageCheckpoint = async () => {
        const curPage = await page.evaluate(() => ({
          url: location.href,
          lower: (document.body?.innerText || '').toLowerCase()
        }), 3500).catch(() => ({ url: '', lower: '' }));
        return isCheckpointState(curPage.url, curPage.lower);
      };

      await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
      await page.waitForTimeout(shouldRun2fa ? 700 : 1200);
      await dismissOnboardingNux(page, log).catch(() => {});
      if (await checkLivePageCheckpoint()) {
        keepProfile = false;
        await handleFatalFailureAndClose({
          item,
          job,
          cleanPhone,
          finalName,
          uid: loginInfo.uid,
          cookies: loginInfo.cookies || '',
          stage: 'Checkpoint',
          reason: 'Account hit Facebook Checkpoint on home/feed verification — skipped Sheet export & removed profile.',
          page,
          connection,
          log
        });
        page = null;
        connection = null;
        reportEntrySaved = true;
        return;
      }

      let twofaRes = { ok: true, verified: true, twoFactorSecret: '', uid: loginInfo.uid, cookies: loginInfo.cookies };
      if (shouldRun2fa) {
        try {
          twofaRes = await enableTwoFactorAndExport(page, { password: effectivePass, log, signal: job.controller.signal });
        } catch (twofaErr) {
          if (job.controller.signal.aborted || job.stopRequested) throw twofaErr;
          log(`⚠️ 2FA step error (${twofaErr.message}) — saving confirmed account to Without 2FA & Sheet...`);
          twofaRes = { ok: false, verified: false, restricted: true, twoFactorSecret: '', uid: loginInfo.uid, cookies: loginInfo.cookies };
        }
        if (twofaRes && twofaRes.checkpoint) {
          keepProfile = false;
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: twofaRes.uid || loginInfo.uid,
            cookies: twofaRes.cookies || loginInfo.cookies || '',
            stage: 'Checkpoint',
            reason: 'Account hit Facebook Checkpoint during 2FA setup.',
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }
      } else {
        log(`⚡ Without-2FA Mode active: ${shouldUploadPic ? 'uploading Profile Pic & exporting' : 'saving Cookies & exporting to Sheet'}...`);
      }

      let picRes = { ok: false, skipped: true };
      if (shouldUploadPic) {
        try {
          picRes = await maybeUploadProfilePicture(page, {
            uid: twofaRes.uid || loginInfo.uid,
            autoProfilePic,
            profilePicFolder,
            aiPicFallback,
            limitedMode: !!profile?.limitedMode,
            log,
            signal: job.controller.signal
          });
        } catch (picErr) {
          if (job.controller.signal.aborted || job.stopRequested) throw picErr;
          log(`⚠️ Profile Pic step error (${picErr.message}) — continuing to save & Sheet export...`);
          picRes = { ok: false, message: picErr.message };
        }
        if (picRes && picRes.checkpoint) {
          keepProfile = false;
          await handleFatalFailureAndClose({
            item,
            job,
            cleanPhone,
            finalName,
            uid: twofaRes.uid || loginInfo.uid,
            cookies: twofaRes.cookies || loginInfo.cookies || '',
            stage: 'Checkpoint',
            reason: 'Account hit Facebook Checkpoint on profile page.',
            page,
            connection,
            log
          });
          page = null;
          connection = null;
          reportEntrySaved = true;
          return;
        }
      }

      const freshSession = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
      const finalUid = freshSession.uid || twofaRes.uid || loginInfo.uid;
      const finalCookies = freshSession.cookies || twofaRes.cookies || loginInfo.cookies;
      const finalSecret = twofaRes.twoFactorSecret || '';

      let pageStatus = 'No Create';
      if (autoCreatePage) {
        try {
          const pageRes = await createFacebookPageOnPage(page, { pageName: generateRandomPageName(), log, signal: job.controller.signal });
          if (pageRes?.ok && pageRes.pageName) {
            pageStatus = pageRes.pageName;
            item.createdPageName = pageRes.pageName;
          }
        } catch {}
      }

      if (await checkLivePageCheckpoint()) {
        keepProfile = false;
        await handleFatalFailureAndClose({
          item,
          job,
          cleanPhone,
          finalName,
          uid: finalUid,
          cookies: finalCookies || '',
          stage: 'Checkpoint',
          reason: 'Account hit Facebook Checkpoint right before export — skipped Without 2FA / Create ID & removed profile.',
          page,
          connection,
          log
        });
        page = null;
        connection = null;
        reportEntrySaved = true;
        return;
      }

      try {
        const updatedProf = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
        updatedProf.uid = finalUid;
        updatedProf.phone = cleanNumForSheet;
        updatedProf.password = effectivePass;
        if (finalSecret) updatedProf.twoFactorSecret = finalSecret;
        if (finalCookies) updatedProf.importCookie = finalCookies;
        updatedProf.composerLogin = { state: 'logged_in', checkedAt: Date.now(), message: 'Login & Confirm Mode' };
        fs.writeFileSync(profileFile, JSON.stringify(updatedProf, null, 2));
      } catch {}

      const record = {
        number: cleanNumForSheet,
        uid: finalUid,
        pass: effectivePass,
        twoFactor: finalSecret,
        mode: shouldRun2fa && finalSecret ? 'with_2fa' : 'no_2fa',
        cookies: finalCookies,
        profileName: finalName,
        page: pageStatus
      };
      const localSaved = saveAccountLocally(record);
      log(`💾 Saved locally to ${path.basename(localSaved.csvPath)} (Number | UID | Pass | 2FA | Cookies | Page: ${pageStatus})`);

      if (effectiveSheetUrl) {
        log('📤 Syncing account row to Live Google Sheet...');
        const sheetRes = await pushToLiveSheet(effectiveSheetUrl, record);
        if (sheetRes.ok) {
          item.sheetSynced = true;
          log(`✅ Live Google Sheet updated [${sheetRes.tab || (record.mode === 'no_2fa' ? 'Without 2FA' : 'Create ID')}]! (UID: ${finalUid})`);
        } else {
          log(`⚠️ Live Sheet sync error: ${sheetRes.message}`);
        }
      }

      saveCreatorReportEntry({
        number: cleanNumForSheet,
        otp: item.otp,
        femaleName: item.femaleName,
        profileName: finalName,
        uid: finalUid,
        pass: String(effectivePass || item.password || '').trim(),
        twoFactor: finalSecret,
        cookies: finalCookies,
        status: 'success',
        stage: shouldRun2fa ? 'Login & 2FA' : 'Login (Without 2FA)',
        reason: `Logged in & confirmed (UID ${finalUid}) & exported cleanly.`
      });
      reportEntrySaved = true;

      await closeCreatorBrowser(page, connection, finalName).catch(() => {});
      page = null;
      connection = null;
    }

    item.state = 'completed';
    job.completed++;
  } catch (err) {
    const isCancel = job.controller.signal.aborted || job.stopRequested || /cancelled/i.test(err.message);
    if (!isCancel && !otpSubmitted && !item.uid && allowFreshBrowserRetry && /proxy|tunnel|ERR_|timed out|CDP/i.test(String(err?.message || ''))) {
      log(`🔄 Pre-OTP Login error (${err.message}) — retrying with NEW proxy IP (${preOtpRetryCount + 1}/${maxPreOtpRetries})...`);
      await closeCreatorBrowser(page, connection, finalName).catch(() => {});
      page = null;
      connection = null;
      return 'fresh_retry_rate_limit';
    }
    log(`❌ Error: ${err.message}`);
    item.state = isCancel ? 'cancelled' : 'failed';
    item.error = err.message;
    if (!isCancel) job.failed++;
    await saveAndSyncCreatorReport(job?.payload?.sheetUrl, {
      number: cleanNumForSheet,
      otp: item.otp,
      profileName: finalName || '',
      uid: item.uid || '',
      pass: String(effectivePass || item.password || '').trim(),
      status: isCancel ? 'cancelled' : 'failed',
      stage: item.failStage || 'Login & Confirm',
      reason: item.failReason || err.message
    }, log);
  } finally {
    job._preOtpControllers?.delete(preOtpAbortCtrl);
    try { page?.session?.close?.(); } catch {}
    try { connection?.browser?.session?.close?.(); } catch {}
    if (finalName) {
      activeCreatorProfiles.delete(finalName);
      if (!keepProfile) {
        item.profileName = null;
        if (job.profileName === finalName) job.profileName = null;
        await closeCreatorBrowser(null, null, finalName).catch(() => {});
        await deleteCreatorProfile(finalName, log);
      }
    }
  }
}

async function executeFbCreatorJob(job) {
  const {
    proxyString = '',
    proxyScheme = 'http',
    autoStickySession = true
  } = job.payload;

  try {
    if (!job.stopRequested && !job.controller.signal.aborted) {
      job.state = 'running';
    }

    let parsedProxy = null;
    let stickySessionsEnabled = false;
    job.runtimeProxyString = String(proxyString || '').trim();
    job.runtimeProxyScheme = proxyScheme || 'http';
    job.runtimeAutoSticky = autoStickySession !== false;
    job.runtimeProxyPool = [];
    job.runtimeProxyCursor = 0;
    if (job.runtimeProxyString) {
      const proxyList = parseProxyList(job.runtimeProxyString, job.runtimeProxyScheme);
      if (proxyList.length === 1) {
        const res = await buildProxyPoolWithSticky(proxyList, autoStickySession, (m) => logJob(job, m));
        job.runtimeProxyPool = res.pool;
        parsedProxy = res.parsedProxy;
        stickySessionsEnabled = res.stickySessionsEnabled;
        logJob(job, `Proxy configured: ${parsedProxy.scheme}://${parsedProxy.host}:${parsedProxy.port}${parsedProxy.username ? ' (authenticated)' : ''}`);
      } else if (proxyList.length > 1) {
        const res = await buildProxyPoolWithSticky(proxyList, autoStickySession, (m) => logJob(job, m));
        job.runtimeProxyPool = res.pool;
        parsedProxy = res.parsedProxy;
        stickySessionsEnabled = res.stickySessionsEnabled;
        const stickyCount = res.pool.filter(p => p._stickyEnabled).length;
        logJob(job, `🔒 Multiple Proxies configured: ${res.pool.length} proxies (rotating per browser/account${stickyCount ? ` · Sticky IP on ${stickyCount}/${res.pool.length}` : ''})`);
      } else {
        logJob(job, 'No proxy specified — launching with direct network.');
      }
    } else {
      logJob(job, 'No proxy specified — launching with direct network.');
    }
    job.runtimeParsedProxy = parsedProxy;
    job.runtimeStickyEnabled = stickySessionsEnabled;

    const items = job.items;
    const limit = Math.min(job.parallel, items.length);
    let cursor = 0;

    if (job.payload?.filterOnlyMode === true) {
      logJob(job, `🔍 Filter Mode Active: Checking ${items.length} number(s) across ${limit} parallel browser(s) on ${FB_FILTER_REG_URL}...`);
      const pendingFilterItems = [...items];
      job._pendingQueue = pendingFilterItems;
      let activeFilterWorkers = 0;
      const nextFilterItem = () => {
        if (job.stopRequested || job.controller.signal.aborted) return null;
        return pendingFilterItems.shift() || null;
      };
      const requeueFilterItem = (it) => {
        if (!it || job.stopRequested || job.controller.signal.aborted) return;
        it.state = 'queued';
        it.profileName = null;
        it.failStage = null;
        it.failReason = null;
        it.error = null;
        pendingFilterItems.unshift(it);
      };
      await Promise.all(
        Array.from({ length: limit }, async (_, slotIdx) => {
          if (slotIdx > 0) {
            await new Promise(r => setTimeout(r, slotIdx * 1200 + Math.floor(Math.random() * 400)));
          }
          await runFilterWorkerSlot(job, parsedProxy, {
            slotIndex: slotIdx,
            parallelSlots: limit,
            stickySessionsEnabled,
            nextItemFn: nextFilterItem,
            requeueItemFn: requeueFilterItem,
            hasActiveWorkersFn: () => activeFilterWorkers > 0,
            onItemStartFn: () => { activeFilterWorkers++; },
            onItemEndFn: () => { activeFilterWorkers = Math.max(0, activeFilterWorkers - 1); }
          });
        })
      );
    } else if (job.payload?.mumuMode === true || job.payload?.realPhoneMode === true) {
      const mumuInfo = await listMuMuDevices();
      const wantMumu = job.payload?.mumuMode === true;
      const wantRealPhone = job.payload?.realPhoneMode === true;
      const allRealDevices = Array.isArray(mumuInfo.realDevices)
        ? mumuInfo.realDevices
        : (mumuInfo.devices || []).filter(d => d.isRealDevice);
      const allMumuDevices = Array.isArray(mumuInfo.mumuDevices)
        ? mumuInfo.mumuDevices
        : (mumuInfo.devices || []).filter(d => !d.isRealDevice);

      const requestedMumuCount = wantMumu
        ? Math.max(1, Number(job.payload?.mumuDeviceCount) || limit || allMumuDevices.length || 1)
        : 0;
      const selectedMumuDevices = wantMumu ? allMumuDevices.slice(0, requestedMumuCount) : [];
      const selectedRealDevices = wantRealPhone ? allRealDevices : [];

      if (wantMumu && !selectedMumuDevices.length && wantRealPhone && selectedRealDevices.length) {
        logJob(job, '⚠️ কোনো চালু MuMu Player পাওয়া যায়নি — শুধু Real Android Phone দিয়েই চালানো হচ্ছে...');
      }
      if (wantRealPhone && !selectedRealDevices.length && wantMumu && selectedMumuDevices.length) {
        logJob(job, '⚠️ কোনো Real Android Phone পাওয়া যায়নি — শুধু MuMu Player দিয়েই চালানো হচ্ছে...');
      }

      const devices = [...selectedMumuDevices, ...selectedRealDevices];
      if (!devices.length) {
        throw new Error(wantRealPhone && !wantMumu
          ? 'কোনো Real Android Phone (USB / scrcpy ADB) কানেক্টেড পাওয়া যায়নি।'
          : (wantMumu && !wantRealPhone
              ? (mumuInfo.error || 'কোনো চালু MuMu Player পাওয়া যায়নি।')
              : 'কোনো চালু MuMu Player বা Real Android Phone পাওয়া যায়নি।'));
      }

      const mumuLimit = Math.min(devices.length, items.length);
      if (selectedRealDevices.length > 0) {
        const scRes = await launchScrcpyMirrors(selectedRealDevices, job.payload?.screenBounds).catch(() => null);
        if (scRes?.launchedCount > 0) {
          logJob(job, `📲 Opened Mobile View (scrcpy) on laptop screen for ${scRes.launchedCount} phone(s)...`);
        }
      }
      if (selectedMumuDevices.length > 0) {
        await arrangeMuMuWindows(job.payload?.screenBounds).catch(() => {});
      }

      const mumuAppLabel = job.payload?.mumuApp === 'fb_lite' ? 'Facebook Lite' : 'FBX Create';
      const phoneAppLabel = job.payload?.realPhoneApp === 'fbx'
        ? 'FBX Create'
        : (job.payload?.realPhoneApp === 'fb_lite_phone_id' ? 'Facebook Lite · Phone ID Only' : 'Facebook Lite');
      const modeTitle = (selectedMumuDevices.length && selectedRealDevices.length)
        ? `📱📲 MuMu (${mumuAppLabel}) + Real Phone (${phoneAppLabel})`
        : (selectedRealDevices.length
            ? `📲 Real Android Phone (ADB · ${phoneAppLabel})`
            : `📱 MuMu Player (${mumuAppLabel})`);
      logJob(job, `${modeTitle} Mode Active: ${devices.length} device(s) connected [${devices.map(d => `${d.name}:${d.serial}`).join(', ')}] — using ${mumuLimit} device(s)...`);

      const pendingItems = [...items];
      job._pendingQueue = pendingItems;
      const pauseAfterRound = selectedMumuDevices.length > 0 && selectedRealDevices.length === 0 && job.payload?.mumuPauseAfterRound === true;
      const maxDeviceSlots = devices.length;

      const bgChains = [Promise.resolve(), Promise.resolve()];
      let bgChainIdx = 0;
      const bgPromises = [];
      const enqueueBgExtraction = (bgTask) => {
        const slot = bgChainIdx++ % bgChains.length;
        const p = bgChains[slot].then(() => extractFbLiteCookiesInBackground(bgTask));
        bgChains[slot] = p.catch(() => {});
        bgPromises.push(p);
        return p;
      };

      const runSlotItem = async (slotIndex, current) => {
        const { parsedProxy: liveProxy, stickySessionsEnabled: liveSticky } = await pickNextRuntimeProxy(job);
        const dev = devices[slotIndex];
        const devUseFbLite = dev.isRealDevice
          ? (job.payload?.realPhoneApp !== 'fbx')
          : (job.payload?.mumuApp === 'fb_lite');
        const phoneIdOnly = !!(dev.isRealDevice && job.payload?.realPhoneApp === 'fb_lite_phone_id');
        const runner = devUseFbLite ? runSingleFbLiteAccount : runSingleMuMuAccount;
        const outcome = await runner(job, current, dev, {
          adbPath: mumuInfo.adbPath,
          managerPath: mumuInfo.managerPath,
          slotIndex,
          phoneIdOnly,
          parsedProxy: liveProxy,
          stickySessionsEnabled: liveSticky,
          applyProxyStickySession,
          generateRandomPersonName,
          resolveCreatorNameAndGender,
          resolveTargetGender,
          generateRandomBirthday,
          generateRandomPassword,
          waitIfPaused,
          pauseFbCreatorJob,
          saveAndSyncCreatorReport,
          isTemporaryIpBlockText,
          isFeatureLimitText,
          enqueueBgExtraction,
          logJob
        });
        if ((outcome === 'auto_pause_requeue' || outcome === 'pre_otp_retry' || outcome === 'pre_otp_retry_same') && !job.stopRequested && !job.controller.signal.aborted) {
          current.state = 'queued';
          current.profileName = null;
          current.failStage = null;
          current.failReason = null;
          current.error = null;
          if (outcome === 'auto_pause_requeue' || outcome === 'pre_otp_retry_same') pendingItems.unshift(current);
          else pendingItems.push(current);
        }
        return outcome;
      };

      if (pauseAfterRound) {
        let roundNum = 1;
        while (pendingItems.length > 0 && !job.stopRequested && !job.controller.signal.aborted) {
          await waitIfPaused(job);
          if (job.stopRequested || job.controller.signal.aborted) break;
          await syncJobRuntimeConfig(job);

          const roundBatch = [];
          for (let slotIdx = 0; slotIdx < maxDeviceSlots && pendingItems.length > 0; slotIdx++) {
            roundBatch.push({ slotIdx, item: pendingItems.shift() });
          }
          if (!roundBatch.length) break;

          logJob(job, `🔄 [Round ${roundNum}] Running ${roundBatch.length} account(s) across ${roundBatch.length} MuMu device(s) (Queue left after round: ${pendingItems.length})...`);
          await Promise.all(
            roundBatch.map(async ({ slotIdx, item }) => {
              if (job.stopRequested || job.controller.signal.aborted) {
                item.state = 'queued';
                pendingItems.unshift(item);
                return;
              }
              await runSlotItem(slotIdx, item);
            })
          );

          if (job.stopRequested || job.controller.signal.aborted) break;

          if (pendingItems.length > 0) {
            const roundReason = `Round ${roundNum} (${roundBatch.length}টি) শেষ — Airplane Mode On/Off করে নতুন IP নিন, তারপর Resume চাপুন! (বাকি: ${pendingItems.length}টি)`;
            logJob(job, `⏸️ [Round ${roundNum} Complete] All ${roundBatch.length} MuMu device(s) finished & cleared! ${pendingItems.length} number(s) remaining — auto-pausing for IP change...`);
            pauseFbCreatorJob(job.id, { autoReason: roundReason, autoType: 'round_complete' });
            await waitIfPaused(job);
            roundNum++;
          }
        }
      } else {
        let activeMumuWorkers = 0;
        const worker = async (slotIndex) => {
          while (!job.stopRequested && !job.controller.signal.aborted) {
            await waitIfPaused(job);
            if (job.stopRequested || job.controller.signal.aborted) break;
            const current = pendingItems.shift();
            if (!current) {
              if (activeMumuWorkers > 0) {
                await new Promise(r => setTimeout(r, 600));
                continue;
              }
              break;
            }
            activeMumuWorkers++;
            try {
              await runSlotItem(slotIndex, current);
            } finally {
              activeMumuWorkers = Math.max(0, activeMumuWorkers - 1);
            }
          }
        };

        await Promise.all(Array.from({ length: mumuLimit }, (_, slotIdx) => worker(slotIdx)));
      }

      if (bgPromises.length > 0 && !job.controller.signal.aborted) {
        logJob(job, `⏳ Waiting for ${bgPromises.length} background Cookie & Sheet extraction(s) to complete...`);
        await Promise.allSettled(bgPromises);
      }
    } else {
      logJob(job, `Starting ${items.length} account(s) with ${limit} parallel browser(s)${stickySessionsEnabled ? ' [Unique Sticky IP per Browser]' : ''}...`);

      const pendingItems = [...items];
      job._pendingQueue = pendingItems;
      let activeWorkers = 0;

      const worker = async (slotIndex) => {
        // Stagger parallel startups slightly so multiple browsers don't stampede /reg/ at the exact same ms
        if (slotIndex > 0) {
          const staggerMs = slotIndex * 1600 + Math.floor(Math.random() * 500);
          await new Promise(r => setTimeout(r, staggerMs));
        }
        while (!job.stopRequested && !job.controller.signal.aborted) {
          const pausedMs = await waitIfPaused(job);
          if (job.stopRequested || job.controller.signal.aborted) break;
          if (pausedMs > 0 && slotIndex > 0) {
            await new Promise(r => setTimeout(r, slotIndex * 600 + Math.floor(Math.random() * 250)));
            await waitIfPaused(job);
            if (job.stopRequested || job.controller.signal.aborted) break;
          }
          const current = pendingItems.shift();
          if (!current) {
            if (activeWorkers > 0) {
              await new Promise(r => setTimeout(r, 600));
              continue;
            }
            break;
          }
          activeWorkers++;
          try {
            const maxPreOtpRetries = 1;
            let ipAttempt = 0;
            let dupUidRetryCount = 0;
            while (!job.stopRequested && !job.controller.signal.aborted) {
              const stepPausedMs = await waitIfPaused(job);
              if (job.stopRequested || job.controller.signal.aborted) {
                if (ipAttempt > 0 || dupUidRetryCount > 0) {
                  current.state = 'cancelled';
                  current.error = 'Cancelled before fresh-browser retry.';
                }
                break;
              }
              if (stepPausedMs > 0 && slotIndex > 0) {
                await new Promise(r => setTimeout(r, slotIndex * 600));
                await waitIfPaused(job);
                if (job.stopRequested || job.controller.signal.aborted) break;
              }
              if (ipAttempt > 0 || dupUidRetryCount > 0) {
                current.state = 'queued';
                current.profileName = null;
                current.uid = null;
                current.cookies = null;
                current.failStage = null;
                current.failReason = null;
                current.error = null;
                await new Promise(r => setTimeout(r, 900));
              }
              const { parsedProxy: liveProxy, stickySessionsEnabled: liveSticky, proxyIndex, poolSize } = await pickNextRuntimeProxy(job);
              const runnerFn = job.payload?.loginConfirmMode === true ? runSingleLoginConfirmItem : runSingleAccountItem;
              const outcome = await runnerFn(job, current, liveProxy, {
                slotIndex,
                parallelSlots: limit,
                stickySessionsEnabled: liveSticky,
                allowFreshBrowserRetry: ipAttempt < maxPreOtpRetries,
                preOtpRetryCount: ipAttempt,
                maxPreOtpRetries,
                proxyIndex,
                poolSize
              });
              if (outcome === 'auto_pause_requeue') {
                current.state = 'queued';
                current.profileName = null;
                current.uid = null;
                current.cookies = null;
                current.failStage = null;
                current.failReason = null;
                current.error = null;
                pendingItems.unshift(current);
                break;
              }
              if (outcome === 'fresh_retry_rate_limit' && ipAttempt < maxPreOtpRetries) {
                ipAttempt++;
                continue;
              }
              if (outcome === 'retry_duplicate_uid_alt_pass' && dupUidRetryCount < 1) {
                dupUidRetryCount++;
                continue;
              }
              break;
            }
          } finally {
            activeWorkers--;
          }
        }
      };

      await Promise.all(Array.from({ length: limit }, (_, slotIdx) => worker(slotIdx)));
    }

    if (job.controller.signal.aborted) {
      job.state = 'cancelled';
      logJob(job, 'Force-stopped via Stop All — all browsers closed.');
    } else if (job.stopRequested) {
      job.state = 'cancelled';
      logJob(job, `⏹️ Cancelled queue cleanly — active browser(s) finished (${job.completed} succeeded${job.failed ? `, ${job.failed} failed` : ''}).`);
    } else if (job.failed === job.total && job.total > 0) {
      job.state = 'failed';
      job.error = items[0]?.error || 'All accounts failed.';
      logJob(job, `Batch finished: 0 succeeded, ${job.failed} failed.`);
    } else {
      job.state = 'completed';
      logJob(job, `✅ Batch finished! Completed: ${job.completed}/${job.total}${job.failed ? `, Failed: ${job.failed}` : ''}`);
    }
    job.completedAt = Date.now();
  } catch (err) {
    logJob(job, `❌ Error: ${err.message}`);
    job.error = err.message;
    job.state = 'failed';
    job.completedAt = Date.now();
  }
}

function buildCreatorQueueItem(acc, index) {
  let rawPhone = String(acc?.phone || '').trim();
  let rawPass = String(acc?.pass || acc?.password || '').trim();
  let rawOtp = String(acc?.otp || '').trim();
  if (!rawOtp && /[|\t,:;/]/.test(rawPhone)) {
    const parts = rawPhone.split(/[|\t,:;/]+/).map(s => s.trim()).filter(Boolean);
    rawPhone = parts[0] || '';
    if (parts.length >= 3) {
      if (!rawPass) rawPass = parts[1] || '';
      rawOtp = (parts[2] || '').split(/\s+/)[0] || '';
    } else {
      rawOtp = (parts[1] || '').split(/\s+/)[0] || '';
    }
  }
  return {
    index,
    phone: rawPhone,
    pass: rawPass,
    otp: rawOtp,
    profileName: null,
    uid: null,
    twoFactorSecret: null,
    createdPageName: null,
    sheetSynced: false,
    femaleName: null,
    birthday: null,
    userAgent: null,
    state: 'queued',
    error: null
  };
}

async function syncJobRuntimeConfig(job) {
  if (!job) return { parsedProxy: null, stickySessionsEnabled: false };
  if (!job._liveSyncPromise) {
    job._liveSyncPromise = Promise.resolve();
  }
  const run = job._liveSyncPromise.then(async () => {
    const pending = job._pendingLiveProxy;
    if (pending) {
      job._pendingLiveProxy = null;
      job.runtimeProxyString = String(pending.proxyString || '').trim();
      job.runtimeProxyScheme = pending.proxyScheme || 'http';
      job.runtimeAutoSticky = pending.autoStickySession !== false;
      if (!job.runtimeProxyString) {
        job.runtimeProxyPool = [];
        job.runtimeProxyCursor = 0;
        job.runtimeParsedProxy = null;
        job.runtimeStickyEnabled = false;
        logJob(job, '🔄 [Live Proxy Updated] Proxy cleared — using Direct Network!');
      } else {
        try {
          const nextList = parseProxyList(job.runtimeProxyString, job.runtimeProxyScheme);
          const built = await buildProxyPoolWithSticky(nextList, job.runtimeAutoSticky, (m) => logJob(job, m));
          job.runtimeProxyPool = built.pool;
          job.runtimeProxyCursor = 0;
          job.runtimeParsedProxy = built.parsedProxy;
          job.runtimeStickyEnabled = built.stickySessionsEnabled;
          if (built.pool.length > 1) {
            logJob(job, `🔄 [Live Proxy Updated] Pool of ${built.pool.length} proxies (rotating per browser/account)`);
          } else if (built.parsedProxy) {
            const p = built.parsedProxy;
            logJob(job, `🔄 [Live Proxy Updated] ${p.scheme}://${p.host}:${p.port}${p.username ? ` (${p.username})` : ''}`);
          } else {
            logJob(job, '🔄 [Live Proxy Updated] No proxies found — using Direct Network!');
          }
        } catch (err) {
          logJob(job, `⚠️ [Live Proxy] Invalid proxy ignored: ${err.message}`);
        }
      }
    }
    return {
      parsedProxy: job.runtimeParsedProxy || null,
      stickySessionsEnabled: !!job.runtimeStickyEnabled,
      pool: Array.isArray(job.runtimeProxyPool) ? job.runtimeProxyPool : []
    };
  });
  job._liveSyncPromise = run.catch(() => {});
  return run;
}

async function pickNextRuntimeProxy(job) {
  await syncJobRuntimeConfig(job);
  const pool = Array.isArray(job?.runtimeProxyPool) ? job.runtimeProxyPool : [];
  if (!pool.length) {
    return {
      parsedProxy: job?.runtimeParsedProxy || null,
      stickySessionsEnabled: !!job?.runtimeStickyEnabled,
      proxyIndex: job?.runtimeParsedProxy ? 1 : 0,
      poolSize: job?.runtimeParsedProxy ? 1 : 0
    };
  }
  const cursor = Number(job.runtimeProxyCursor) || 0;
  const idx = cursor % pool.length;
  job.runtimeProxyCursor = (idx + 1) % pool.length;
  const chosen = pool[idx];
  return {
    parsedProxy: chosen,
    stickySessionsEnabled: !!chosen._stickyEnabled,
    proxyIndex: idx + 1,
    poolSize: pool.length
  };
}

function updateLiveFbCreatorJob(jobId, updates = {}) {
  const job = fbCreatorJobs.get(jobId);
  if (!job || ['completed', 'failed', 'cancelled', 'stopping'].includes(job.state) || job.stopRequested) {
    return { ok: false, error: 'No active job to update' };
  }
  let proxyUpdated = false;
  let addedCount = 0;

  if (updates && typeof updates.proxyString === 'string') {
    const nextProxyStr = updates.proxyString.trim();
    const nextScheme = updates.proxyScheme || job.payload?.proxyScheme || 'http';
    const nextAutoSticky = updates.autoStickySession !== undefined
      ? updates.autoStickySession !== false
      : (job.payload?.autoStickySession !== false);
    const curProxyStr = String(job._pendingLiveProxy?.proxyString ?? job.runtimeProxyString ?? job.payload?.proxyString ?? '').trim();
    const curScheme = job._pendingLiveProxy?.proxyScheme ?? job.runtimeProxyScheme ?? job.payload?.proxyScheme ?? 'http';
    const curAutoSticky = job._pendingLiveProxy?.autoStickySession ?? job.runtimeAutoSticky ?? (job.payload?.autoStickySession !== false);

    if (nextProxyStr !== curProxyStr || nextScheme !== curScheme || nextAutoSticky !== curAutoSticky) {
      let valid = true;
      if (nextProxyStr) {
        try { parseProxyList(nextProxyStr, nextScheme); } catch { valid = false; }
      }
      if (valid) {
        job._pendingLiveProxy = {
          proxyString: nextProxyStr,
          proxyScheme: nextScheme,
          autoStickySession: nextAutoSticky
        };
        job.payload.proxyString = nextProxyStr;
        job.payload.proxyScheme = nextScheme;
        job.payload.autoStickySession = nextAutoSticky;
        proxyUpdated = true;
      }
    }
  }

  if (updates && Array.isArray(updates.accounts) && updates.accounts.length) {
    const existingDigits = new Set(
      (job.items || [])
        .map(it => String(it?.phone || '').replace(/\D+/g, ''))
        .filter(Boolean)
    );
    for (const acc of updates.accounts) {
      const candidate = buildCreatorQueueItem(acc, job.items.length + 1);
      const digits = String(candidate.phone || '').replace(/\D+/g, '');
      if (!digits || existingDigits.has(digits)) continue;
      existingDigits.add(digits);
      job.items.push(candidate);
      if (Array.isArray(job._pendingQueue)) {
        job._pendingQueue.push(candidate);
      }
      addedCount++;
    }
    if (addedCount > 0) {
      job.total = job.items.length;
      const modeHint = job.paused ? 'while paused' : 'to live running queue';
      logJob(job, `➕ [Live Queue Updated] Added ${addedCount} new number(s) ${modeHint} (Total: ${job.total}).`);
    }
  }

  if (updates && typeof updates === 'object') {
    const changedNotes = [];
    if (typeof updates.platform === 'string' && updates.platform && updates.platform !== job.payload.platform) {
      job.payload.platform = updates.platform;
      changedNotes.push(`Platform: ${updates.platform}`);
    }
    if (typeof updates.browserProfileMode === 'string' && (updates.browserProfileMode === 'guest' || updates.browserProfileMode === 'fresh') && updates.browserProfileMode !== job.payload.browserProfileMode) {
      job.payload.browserProfileMode = updates.browserProfileMode;
      changedNotes.push(`Browser: ${updates.browserProfileMode === 'fresh' ? 'Fresh Mode' : 'Guest Mode'}`);
    }
    if (typeof updates.limitedMode === 'boolean' && updates.limitedMode !== (job.payload.limitedMode === true)) {
      job.payload.limitedMode = updates.limitedMode;
      changedNotes.push(`Limited Mobile: ${updates.limitedMode ? 'On' : 'Off'}`);
    }
    if (typeof updates.loginConfirmMode === 'boolean' && updates.loginConfirmMode !== (job.payload.loginConfirmMode === true)) {
      job.payload.loginConfirmMode = updates.loginConfirmMode;
      changedNotes.push(`Login & Confirm: ${updates.loginConfirmMode ? 'On' : 'Off'}`);
    }
    if (typeof updates.loginPassword === 'string' && updates.loginPassword !== job.payload.loginPassword) {
      job.payload.loginPassword = updates.loginPassword;
      changedNotes.push('Login Password Updated');
    }
    if (typeof updates.pauseAfterOtp === 'boolean' && updates.pauseAfterOtp !== (job.payload.pauseAfterOtp === true)) {
      job.payload.pauseAfterOtp = updates.pauseAfterOtp;
      changedNotes.push(`Pause After OTP: ${updates.pauseAfterOtp ? 'On' : 'Off'}`);
    }
    if (typeof updates.limitedResendOtp === 'boolean' && updates.limitedResendOtp !== (job.payload.limitedResendOtp === true)) {
      job.payload.limitedResendOtp = updates.limitedResendOtp;
      changedNotes.push(`Resend OTP: ${updates.limitedResendOtp ? 'On' : 'Off'}`);
    }
    if (typeof updates.warmupFirst === 'boolean' && updates.warmupFirst !== (job.payload.warmupFirst !== false)) {
      job.payload.warmupFirst = updates.warmupFirst;
      changedNotes.push(`Warm-up: ${updates.warmupFirst ? 'On' : 'Off'}`);
    }
    if (typeof updates.randomPassword === 'boolean' && updates.randomPassword !== (job.payload.randomPassword === true)) {
      job.payload.randomPassword = updates.randomPassword;
      changedNotes.push(`Random Pass: ${updates.randomPassword ? 'On' : 'Off'}`);
    }
    if (typeof updates.password === 'string' && updates.password !== job.payload.password) {
      job.payload.password = updates.password;
      if (!changedNotes.some(n => n.startsWith('Random Pass'))) changedNotes.push('Password Updated');
    }
    if (Array.isArray(updates.customNames)) {
      const nextNames = updates.customNames.map(s => String(s || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      const prevNames = Array.isArray(job.payload.customNames) ? job.payload.customNames : [];
      if (JSON.stringify(nextNames) !== JSON.stringify(prevNames)) {
        job.payload.customNames = nextNames;
        changedNotes.push(`Custom Names: ${nextNames.length || 'Random'}`);
      }
    }
    if (typeof updates.repeatCustomNames === 'boolean' && updates.repeatCustomNames !== (job.payload.repeatCustomNames !== false)) {
      job.payload.repeatCustomNames = updates.repeatCustomNames;
      changedNotes.push(`Repeat Names: ${updates.repeatCustomNames ? 'On' : 'Off'}`);
    }
    if (typeof updates.genderMode === 'string' && ['auto', 'female', 'male', 'random'].includes(updates.genderMode) && updates.genderMode !== (job.payload.genderMode || 'auto')) {
      job.payload.genderMode = updates.genderMode;
      changedNotes.push(`Gender: ${updates.genderMode}`);
    }
    if (changedNotes.length > 0) {
      logJob(job, `🔄 [Live Settings Updated] Next browser(s) will use → ${changedNotes.join(' · ')}`);
    }
  }

  return { ok: true, proxyUpdated, addedCount, total: job.total };
}

function startFbCreatorJob(payload) {
  if (payload?.sheetUrl && payload.sheetUrl.trim()) {
    saveSheetUrl(payload.sheetUrl);
  }
  if (payload?.proxyString && payload.proxyString.trim()) {
    parseProxyList(payload.proxyString, payload.proxyScheme || 'http');
  }

  const rawAccounts = Array.isArray(payload?.accounts) && payload.accounts.length
    ? payload.accounts
    : [{ phone: payload?.phone || '', otp: payload?.otp || '' }];

  const items = rawAccounts.map((acc, i) => buildCreatorQueueItem(acc, i + 1));

  const parallel = Math.min(10, Math.max(1, Math.floor(Number(payload?.parallel) || 1)));
  const jobId = 'fc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  const job = {
    id: jobId,
    state: 'queued',
    payload,
    items,
    total: items.length,
    completed: 0,
    failed: 0,
    parallel,
    logs: [],
    profileName: null,
    userAgent: null,
    femaleName: null,
    birthday: null,
    gender: 'Female',
    phone: items[0]?.phone || '',
    otp: items[0]?.otp || '',
    error: null,
    startedAt: Date.now(),
    completedAt: null,
    paused: false,
    autoPausedReason: '',
    autoPausedType: '',
    _directIpThrottleStreak: 0,
    _filterFailureStreak: 0,
    _pauseWaiters: new Set(),
    stopRequested: false,
    controller: new AbortController()
  };

  fbCreatorJobs.set(jobId, job);
  executeFbCreatorJob(job).catch(err => {
    job.state = 'failed';
    job.error = err.message;
    logJob(job, `Fatal error: ${err.message}`);
  });

  return jobId;
}

function getFbCreatorJob(jobId) {
  const job = fbCreatorJobs.get(jobId);
  if (!job) return null;
  const {
    controller,
    _recentUas,
    _pauseWaiters,
    _preOtpControllers,
    _pendingQueue,
    _pendingLiveProxy,
    _liveSyncPromise,
    runtimeParsedProxy,
    runtimeProxyPool,
    ...safe
  } = job;
  return safe;
}

function summarizeJobFailBuckets(job) {
  let checkpointCount = 0;
  let otherFailCount = 0;
  for (const it of (job?.items || [])) {
    if (it.state !== 'failed') continue;
    const text = `${it.failStage || ''} ${it.failReason || ''} ${it.error || ''}`.toLowerCase();
    if (/checkpoint|confirm you're human|captcha|suspended|locked/.test(text)) {
      checkpointCount++;
    } else {
      otherFailCount++;
    }
  }
  return { checkpointCount, otherFailCount };
}

function getActiveFbCreatorJobSummary() {
  const list = Array.from(fbCreatorJobs.values()).reverse();
  const active = list.find(j => j && !['completed', 'failed', 'cancelled'].includes(j.state));
  if (active) {
    const { checkpointCount, otherFailCount } = summarizeJobFailBuckets(active);
    return {
      active: true,
      id: active.id,
      state: active.state,
      paused: !!active.paused,
      stopRequested: !!active.stopRequested,
      autoPausedReason: active.autoPausedReason || '',
      autoPausedType: active.autoPausedType || '',
      completed: Number(active.completed || 0),
      failed: Number(active.failed || 0),
      checkpointCount,
      otherFailCount,
      total: Number(active.total || 0),
      filterOnlyMode: !!active.payload?.filterOnlyMode,
      browserProfileMode: active.payload?.browserProfileMode === 'fresh' ? 'fresh' : 'guest'
    };
  }

  let reports = [];
  try { reports = loadCreatorReports(); } catch {}
  if (reports.length === 0) {
    return { active: false, total: 0, completed: 0, failed: 0, checkpointCount: 0, otherFailCount: 0 };
  }

  const latest = list[0];
  if (latest) {
    const { checkpointCount, otherFailCount } = summarizeJobFailBuckets(latest);
    return {
      active: false,
      id: latest.id,
      state: latest.state || 'completed',
      paused: false,
      stopRequested: false,
      autoPausedReason: '',
      autoPausedType: '',
      completed: Number(latest.completed || 0),
      failed: Number(latest.failed || 0),
      checkpointCount,
      otherFailCount,
      total: Number(latest.total || 0),
      filterOnlyMode: !!latest.payload?.filterOnlyMode
    };
  }

  let completed = 0;
  let checkpointCount = 0;
  let otherFailCount = 0;
  for (const r of reports) {
    if (r.status === 'success') {
      completed++;
      continue;
    }
    const text = `${r.stage || ''} ${r.reason || ''}`.toLowerCase();
    if (text.includes('filter check') || text.includes('valid number')) continue;
    if (/checkpoint|confirm you're human|captcha|suspended|locked/.test(text)) {
      checkpointCount++;
    } else if (r.status === 'failed' || r.status === 'cancelled' || r.status === 'partial') {
      otherFailCount++;
    }
  }
  return {
    active: false,
    state: 'idle',
    completed,
    failed: checkpointCount + otherFailCount,
    checkpointCount,
    otherFailCount,
    total: reports.length,
    filterOnlyMode: false
  };
}

function pauseFbCreatorJob(jobId, { autoReason = '', autoType = '', phone = '' } = {}) {
  const job = fbCreatorJobs.get(jobId);
  if (!job || ['completed', 'failed', 'cancelled', 'stopping'].includes(job.state) || job.stopRequested) return false;
  if (autoReason && !job.autoPausedReason) {
    job.autoPausedReason = autoReason;
  }
  if (autoType && !job.autoPausedType) {
    job.autoPausedType = autoType;
  }
  if (job.paused) return true;
  job.paused = true;
  job.state = 'paused';
  if (autoReason) {
    const label = autoType === 'otp_ready'
      ? 'OTP Ready'
      : (autoType === 'round_complete'
          ? 'Round Complete'
          : (job.payload?.filterOnlyMode ? 'Filter Paused' : 'Direct IP Throttled'));
    const formattedReason = (autoType === 'round_complete' || autoType === 'otp_ready')
      ? autoReason
      : `Reason: ${autoReason} — Change IP / fix issue then click ▶️ Resume!`;
    logJob(job, `⏸️ [Auto-Paused — ${label}] ${phone ? `Unused number "${phone}" kept in queue. ` : ''}${formattedReason}`);
  } else {
    logJob(job, '⏸️ Paused by user — active browser(s) & queue frozen until Resume...');
  }
  return true;
}

function resumeFbCreatorJob(jobId, updates = null) {
  const job = fbCreatorJobs.get(jobId);
  if (!job || ['completed', 'failed', 'cancelled', 'stopping'].includes(job.state) || job.stopRequested) return false;
  if (updates && typeof updates === 'object') {
    updateLiveFbCreatorJob(jobId, updates);
  }
  job.paused = false;
  job.autoPausedReason = '';
  job.autoPausedType = '';
  job._directIpThrottleStreak = 0;
  job._filterFailureStreak = 0;
  job.state = 'running';
  if (job._pauseWaiters && job._pauseWaiters.size) {
    for (const waiter of job._pauseWaiters) {
      try { waiter.resolve(); } catch {}
    }
    job._pauseWaiters.clear();
  }
  logJob(job, '▶️ Resumed — continuing from where paused...');
  return true;
}

function cancelFbCreatorJob(jobId, { force = false } = {}) {
  const job = fbCreatorJobs.get(jobId);
  if (!job || ['completed', 'failed', 'cancelled'].includes(job.state)) return false;

  job.stopRequested = true;
  job.paused = false;
  if (job._pauseWaiters && job._pauseWaiters.size) {
    for (const waiter of job._pauseWaiters) {
      try { waiter.resolve(); } catch {}
    }
    job._pauseWaiters.clear();
  }

  if (force) {
    // Immediate kill (triggered by sidebar "Stop all")
    job.controller.abort();
    job.state = 'cancelled';
    if (job.profileName) {
      stopProfile(job.profileName).catch(() => {});
    }
    for (const item of job.items || []) {
      if (item.profileName) stopProfile(item.profileName).catch(() => {});
      if (item.state === 'queued' || item.state === 'running') item.state = 'cancelled';
    }
    return true;
  }

  // Soft cancel: stop launching new queued numbers, let running browsers finish cleanly & auto-close
  if (job.state !== 'stopping') {
    job.state = 'stopping';
    let runningCount = 0;
    for (const item of job.items || []) {
      if (item.state === 'queued') item.state = 'cancelled';
      else if (item.state === 'running') runningCount++;
    }
    if (runningCount > 0) {
      logJob(job, `⏹️ Cancel requested — stopped queued numbers; waiting for ${runningCount} active browser(s) to complete & auto-close...`);
    } else {
      logJob(job, '⏹️ Cancel requested — stopping queue cleanly...');
    }
  }
  return true;
}

function cancelAllFbCreatorJobs() {
  let cancelled = 0;
  for (const [id, job] of fbCreatorJobs.entries()) {
    if (['queued', 'running', 'stopping'].includes(job.state)) {
      cancelFbCreatorJob(id, { force: true });
      logJob(job, 'Stopped via Stop All.');
      cancelled++;
    }
  }
  return cancelled;
}

function setFbCreatorOtp(jobId, otp) {
  const job = fbCreatorJobs.get(jobId);
  if (!job) return false;
  job.otp = String(otp || '').trim();
  logJob(job, `Received OTP code from user: "${job.otp}"`);
  return true;
}

/**
 * Optionally picks a random photo from user folder (or AI fallback) and uploads it as FB profile picture.
 */
async function maybeUploadProfilePicture(page, { uid = '', autoProfilePic, profilePicFolder, aiPicFallback = true, limitedMode = false, log = () => {}, signal = null } = {}) {
  const hasFolder = !!(profilePicFolder && String(profilePicFolder).trim());
  if (!autoProfilePic && !hasFolder) return { ok: false, skipped: true };
  if (autoProfilePic === false) return { ok: false, skipped: true };
  if (!hasFolder && !aiPicFallback) return { ok: false, skipped: true };

  let picked = null;
  try {
    await page.waitForTimeout(250);
    picked = await pickAndPrepareProfilePic({
      picFolder: profilePicFolder,
      aiFallback: aiPicFallback !== false,
      log
    });
    if (!picked || !picked.filePath) {
      return { ok: false, skipped: true, message: 'No profile image available' };
    }
    const res = await uploadFacebookProfilePicture(page, picked.filePath, { uid, log, signal, limitedMode });
    if (!res?.ok && picked.source === 'local') {
      restoreUnusedLocalPic(picked);
    }
    return res;
  } catch (err) {
    if (picked?.source === 'local') restoreUnusedLocalPic(picked);
    log(`⚠️ Profile picture upload skipped: ${err.message}`);
    return { ok: false, message: err.message };
  } finally {
    if (picked?.isTemp && picked.filePath) {
      try { fs.unlinkSync(picked.filePath); } catch {}
    }
  }
}

/**
 * Runs 2FA setup + Cookie/UID export + Live Google Sheet sync on an existing/open profile.
 */
async function run2faAndExportForProfile(profileName, { sheetUrl = '', password = '', phone = '', auto2fa = true, autoProfilePic = false, profilePicFolder = '', aiPicFallback = true } = {}) {
  const effectiveSheetUrl = String(sheetUrl || loadSheetUrl() || '').trim();
  const profile = loadProfile(profileName);
  const effectivePass = String(profile.password || password || '');
  const effectivePhone = String(phone || profile.phone || '').replace(/^\+/, '');
  const profilesDir = path.join(storageRoot, 'profiles');
  const profileFile = path.join(profilesDir, profileName + '.json');

  let session = getSession(profileName);
  if (!session || session.state !== 'running') {
    await startProfile(profileName, { startMaximized: true });
    session = getSession(profileName);
  }
  if (!session || !session.cdpPort) {
    throw new Error('Could not connect to browser CDP for profile ' + profileName);
  }

  let connection;
  let page;
  const logs = [];
  const log = (m) => {
    logs.push(m);
    console.log(`[2FA:${profileName}] ${m}`);
  };

  try {
    connection = await connectOverCDP(session.cdpPort);
    page = connection.page || await connection.context.newPage();
    await page.forceActive().catch(() => {});

    let twofaRes = null;
    if (auto2fa === false) {
      log('⚡ Without-2FA Mode active: skipping 2FA setup — moving to Profile Pic & Sheet sync...');
      const cur = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
      twofaRes = {
        ok: true,
        verified: true,
        twoFactorSecret: profile.twoFactorSecret || '',
        uid: cur.uid || profile.uid || '',
        cookies: cur.cookies || profile.importCookie || ''
      };
    } else if (profile.twoFactorSecret) {
      log(`🔑 2FA already active on profile (${profile.twoFactorSecret}) — skipping duplicate setup.`);
      const cur = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
      twofaRes = {
        ok: true,
        verified: true,
        twoFactorSecret: profile.twoFactorSecret,
        uid: cur.uid || profile.uid || '',
        cookies: cur.cookies || profile.importCookie || ''
      };
    } else {
      twofaRes = await enableTwoFactorAndExport(page, { password: effectivePass, log });
    }
    if (!twofaRes.uid || !twofaRes.cookies) {
      throw new Error('Profile is not logged in to Facebook yet (missing c_user cookie).');
    }

    const picRes = await maybeUploadProfilePicture(page, {
      uid: twofaRes.uid,
      autoProfilePic,
      profilePicFolder,
      aiPicFallback,
      limitedMode: !!profile?.limitedMode,
      log
    });

    const fresh = await extractFacebookCookiesAndUid(page).catch(() => ({ uid: '', cookies: '' }));
    const finalUid = fresh.uid || twofaRes.uid;
    const finalCookies = fresh.cookies || twofaRes.cookies;

    profile.uid = finalUid;
    if (effectivePhone) profile.phone = effectivePhone;
    if (effectivePass) profile.password = effectivePass;
    if (twofaRes.twoFactorSecret) profile.twoFactorSecret = twofaRes.twoFactorSecret;
    profile.importCookie = finalCookies;
    profile.composerLogin = { state: 'logged_in', checkedAt: Date.now(), message: '2FA enabled via Accounts Center' };
    profile.sheetSync = effectiveSheetUrl
      ? { status: 'pending', tab: '', error: 'Waiting for Google Sheet sync...', updatedAt: Date.now() }
      : { status: 'none', tab: '', error: '', updatedAt: Date.now() };
    fs.writeFileSync(profileFile, JSON.stringify(profile, null, 2));

    const record = {
      number: effectivePhone,
      uid: finalUid,
      pass: effectivePass,
      twoFactor: twofaRes.twoFactorSecret || '',
      cookies: finalCookies,
      profileName,
      page: profile.createdPage?.pageName ? `Created (${profile.createdPage.pageName})` : 'No Create'
    };

    saveAccountLocally(record);

    let sheetResult = null;
    if (effectiveSheetUrl) {
      sheetResult = await pushToLiveSheet(effectiveSheetUrl, record);
    }

    if (twofaRes.verified && (!autoProfilePic || !picRes || picRes.skipped || picRes.ok)) {
      log(`🔒 All steps completed — closing browser "${profileName}"...`);
      try { page?.session?.close?.(); } catch {}
      try { connection?.browser?.session?.close?.(); } catch {}
      page = null;
      connection = null;
      await new Promise(r => setTimeout(r, 500));
      await stopProfile(profileName).catch(() => {});
    }

    return {
      ok: true,
      profileName,
      uid: record.uid,
      twoFactor: record.twoFactor,
      hasCookies: !!record.cookies,
      sheetResult,
      logs
    };
  } finally {
    job._preOtpControllers?.delete(preOtpAbortCtrl);
    try { page?.session?.close?.(); } catch {}
    try { connection?.browser?.session?.close?.(); } catch {}
  }
}

module.exports = {
  parseProxyInput,
  parseProxyList,
  supportsStickySessionTag,
  applyProxyStickySession,
  pickNextRuntimeProxy,
  computeParallelWindowBounds,
  cleanupUncreatedCreatorProfiles,
  cleanupExpiredCreatorProfiles,
  startAutoDelete24hLoop,
  enqueueBackgroundDataDelete,
  generateRandomFemaleName,
  generateRandomMaleName,
  generateRandomPassword,
  resolveDuplicateUidFallbackPassword,
  resolveTargetGender,
  resolveCreatorNameAndGender,
  generateRandomBirthday,
  startFbCreatorJob,
  getFbCreatorJob,
  getActiveFbCreatorJobSummary,
  pauseFbCreatorJob,
  resumeFbCreatorJob,
  updateLiveFbCreatorJob,
  cancelFbCreatorJob,
  cancelAllFbCreatorJobs,
  setFbCreatorOtp,
  run2faAndExportForProfile
};
