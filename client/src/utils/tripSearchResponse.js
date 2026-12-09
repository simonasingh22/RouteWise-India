export const getTripSearchData = (response) => {
  const data = response?.data?.data;
  if (!data || !Array.isArray(data.trips)) {
    throw new TypeError('Trip search response must include data.trips.');
  }
  return data;
};
